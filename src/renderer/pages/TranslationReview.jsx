import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
// 重量级、仅特定模式才用到的面板改为按需分包加载，显著减小「进入英语插件」首屏脚本体积
const PaperReader = React.lazy(() => import("./paper/PaperReader.jsx"));
import ExampleProvenance from "./paper/ExampleProvenance.jsx";
import ExampleList from "./paper/ExampleList.jsx";
import CollocationRecSection from "./paper/CollocationRecSection.jsx";
import { expressionUsesWord } from "./paper/collocationSplit.js";
import QuizSetup from "./QuizSetup.jsx";
const WritingPane = React.lazy(() => import("./english/WritingPane.jsx"));
import Icon from "../components/ui/Icon.jsx";
import ContextMenu from "../components/ui/ContextMenu.jsx";
import { playKey, playError, playLevelUp, primeAudio } from "../lib/typingFx.js";
import { speakText, stopSpeaking } from "../lib/speech.js";
import { useAiTask } from "./english/ai/useAiTask.js";
import AiTaskStatus from "./english/ai/AiTaskStatus.jsx";
import { getAISettings } from "../store/aiSettings.js";

import { correctPrefixLength, groupMaskTokens, revealHint, underscoreSlots } from "../../shared/quizMask.mjs";
import "../translation-review.css";

/* ============================================================
 * W1 共享底座（一）：Toast 分级提示 · 全局撤销栈
 *
 * 用模块级总线做「就近调用」——任意子组件都能 toast.* / pushUndo，
 * 由主组件统一渲染 Toast 与监听 Ctrl+Z，避免把回调层层透传。
 * ============================================================ */

// 每类提示的图标与默认存活时间；配色在 CSS 里按 type 区分
const TOAST_TYPE_META = {
  success: { icon: "check", defaultMs: 3200 },
  warn: { icon: "bell", defaultMs: 4200 },
  error: { icon: "circle-x", defaultMs: 6000 },
  info: { icon: "layers", defaultMs: 3600 },
};

const toastBus = (() => {
  let seq = 0;
  let items = [];
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn(items));
  function dismiss(id) {
    const target = items.find((t) => t.id === id);
    if (target?.timer) clearTimeout(target.timer);
    items = items.filter((t) => t.id !== id);
    emit();
  }
  function show(input) {
    const opts = typeof input === "string" ? { message: input } : (input || {});
    const type = TOAST_TYPE_META[opts.type] ? opts.type : "info";
    const id = ++seq;
    const item = {
      id,
      type,
      message: String(opts.message || ""),
      actionLabel: opts.actionLabel || "",
      onAction: typeof opts.onAction === "function" ? opts.onAction : null,
      timer: null,
    };
    const ttl = opts.duration ?? TOAST_TYPE_META[type].defaultMs;
    items = [...items, item];
    if (items.length > 5) {
      const dropped = items.shift();
      if (dropped?.timer) clearTimeout(dropped.timer);
    }
    emit();
    if (ttl > 0) item.timer = setTimeout(() => dismiss(id), ttl);
    return id;
  }
  return {
    subscribe(fn) { listeners.add(fn); fn(items); return () => listeners.delete(fn); },
    dismiss,
    show,
    success: (message, extra) => show({ ...(extra || {}), message, type: "success" }),
    warn: (message, extra) => show({ ...(extra || {}), message, type: "warn" }),
    error: (message, extra) => show({ ...(extra || {}), message, type: "error" }),
    info: (message, extra) => show({ ...(extra || {}), message, type: "info" }),
  };
})();

const undoBus = (() => {
  let stack = [];
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn(stack.length));
  return {
    subscribe(fn) { listeners.add(fn); fn(stack.length); return () => listeners.delete(fn); },
    push(entry) {
      if (!entry || typeof entry.undo !== "function") return;
      stack.push(entry);
      if (stack.length > 60) stack.shift(); // 防无限增长，只留最近 60 步
      emit();
    },
    get size() { return stack.length; },
    async undo() {
      const entry = stack.pop();
      emit();
      if (!entry) return null;
      try { await entry.undo(); } catch { /* 逆操作失败不影响栈 */ }
      return entry;
    },
  };
})();

/** Toast 渲染宿主：订阅 toastBus，固定在右下角堆叠显示。 */
function ToastHost() {
  const [items, setItems] = useState([]);
  useEffect(() => toastBus.subscribe(setItems), []);
  if (!items.length) return null;
  return (
    <div className="tw-toast-host" role="region" aria-label="通知">
      {items.map((item) => {
        const meta = TOAST_TYPE_META[item.type] || TOAST_TYPE_META.info;
        return (
          <div key={item.id} className={`tw-toast is-${item.type}`} role="status">
            <span className="tw-toast-icon"><Icon name={meta.icon} size={16} /></span>
            <span className="tw-toast-msg">{item.message}</span>
            {item.actionLabel ? (
              <button
                type="button"
                className="tw-toast-action"
                onClick={() => { const fn = item.onAction; toastBus.dismiss(item.id); fn?.(); }}
              >
                {item.actionLabel}
              </button>
            ) : null}
            <button type="button" className="tw-toast-close" onClick={() => toastBus.dismiss(item.id)} aria-label="关闭提示">
              <Icon name="close" size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** 统一错误态：可展示「错误码 + 原因 + 建议 + 重试 + 复制诊断」。error 支持字符串或 { message, code, suggestion, retry }。 */
function ErrorBanner({ error, onDismiss }) {
  if (!error) return null;
  const message = typeof error === "string" ? error : (error.message || "操作失败");
  const suggestion = typeof error === "object" && error ? (error.suggestion || "") : "";
  const code = typeof error === "object" && error ? (error.code || "") : "";
  const retry = typeof error === "object" && error ? error.retry : null;
  const copyDiag = () => {
    const text = `【操作失败】\n错误码：${code || "N/A"}\n原因：${message}\n建议：${suggestion || "无"}\n时间：${new Date().toLocaleString()}`;
    try {
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text);
      toastBus.success("诊断信息已复制");
    } catch { toastBus.error("复制失败，请手动记录错误信息"); }
  };
  return (
    <div className="tw-errorbar" role="alert">
      <span className="tw-errorbar-icon"><Icon name="circle-x" size={16} /></span>
      <div className="tw-errorbar-body">
        <p className="tw-errorbar-msg">
          {code ? <code className="tw-errorbar-code">{code}</code> : null}
          {message}
        </p>
        {suggestion ? <p className="tw-errorbar-tip">{suggestion}</p> : null}
      </div>
      <div className="tw-errorbar-actions">
        <button type="button" className="tw-btn tw-btn-ghost tw-errorbar-btn" onClick={copyDiag}>复制诊断</button>
        {typeof retry === "function" ? (
          <button type="button" className="tw-btn tw-btn-ghost tw-errorbar-btn" onClick={() => retry()}>重试</button>
        ) : null}
        {onDismiss ? (
          <button type="button" className="tw-toast-close" onClick={onDismiss} aria-label="关闭错误提示">
            <Icon name="close" size={13} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** 命令面板：模糊检索动作，↑↓ 选择、Enter 执行、Esc 关闭。 */
function CommandPalette({ open, onClose, commands }) {
  const [term, setTerm] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    setTerm("");
    setActive(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(timer);
  }, [open]);
  const filtered = useMemo(() => {
    const q = term.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => `${c.label} ${c.keywords || ""}`.toLowerCase().includes(q));
  }, [term, commands]);
  useEffect(() => {
    setActive((a) => Math.min(a, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);
  if (!open) return null;
  const runAt = (i) => {
    const cmd = filtered[i];
    if (!cmd) return;
    onClose();
    Promise.resolve().then(() => cmd.run?.());
  };
  return (
    <div className="tw-palette-mask" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="tw-palette" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="tw-palette-search">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            value={term}
            onChange={(event) => { setTerm(event.target.value); setActive(0); }}
            placeholder="输入命令或页面名称，↑↓ 选择 · Enter 执行 · Esc 关闭"
            aria-label="搜索命令"
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setActive((a) => Math.min(filtered.length - 1, a + 1)); }
              else if (event.key === "ArrowUp") { event.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              else if (event.key === "Enter") { event.preventDefault(); runAt(active); }
              else if (event.key === "Escape") { event.preventDefault(); onClose(); }
            }}
          />
        </div>
        <ul className="tw-palette-list">
          {filtered.length ? filtered.map((cmd, i) => (
            <li key={cmd.id}>
              <button
                type="button"
                className={`tw-palette-item ${i === active ? "is-active" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => runAt(i)}
              >
                <span className="tw-palette-label">{cmd.label}</span>
                {i === active ? <span className="tw-palette-enter">↵</span> : null}
              </button>
            </li>
          )) : <li className="tw-palette-empty">没有匹配的命令</li>}
        </ul>
        <div className="tw-palette-foot">↑↓ 选择 · Enter 执行 · Esc 关闭</div>
      </div>
    </div>
  );
}

/** 快捷键帮助浮层。 */
function ShortcutsHelp({ open, onClose }) {
  if (!open) return null;
  const rows = [
    ["Enter", "下一张词卡 / 提交作答"],
    ["Shift + Enter", "上一张词卡"],
    ["← / →", "观看页上一张 / 下一张"],
    ["Home / End", "观看页第一张 / 最后一张"],
    ["Esc", "清空当前输入 / 关闭浮层"],
    ["Backspace", "观看页把当前词标熟，再按取消"],
    ["Ctrl + K", "打开命令面板"],
    ["Ctrl + Z", "撤销上一步（星标 / 熟词 / 分类 / 删除）"],
    ["Ctrl + Enter", "显示答案（小测）"],
    ["1 - 4", "选择选项（中英匹配）"],
    ["?", "显示本帮助"],
  ];
  return (
    <div className="tw-help-mask" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="tw-help" role="dialog" aria-modal="true" aria-label="快捷键帮助">
        <header className="tw-help-head">
          <h3>快捷键</h3>
          <button type="button" className="tw-toast-close" onClick={onClose} aria-label="关闭帮助">
            <Icon name="close" size={14} />
          </button>
        </header>
        <dl className="tw-help-list">
          {rows.map(([key, desc]) => (
            <div className="tw-help-row" key={key}>
              <dt><kbd>{key}</kbd></dt>
              <dd>{desc}</dd>
            </div>
          ))}
        </dl>
        <p className="tw-help-foot">键位可在「设置」里自定义下一张 / 上一张 / 清空。</p>
      </div>
    </div>
  );
}

const NAV_ITEMS = [
  { id: "review", label: "学习复习", icon: "book-open", group: "study" },
  { id: "view", label: "观看单词", icon: "book-open", group: "study" },

  { id: "quiz", label: "小测", icon: "check", group: "study" },
  { id: "sentence", label: "长难句", icon: "quote", group: "study" },
  { id: "writing", label: "写作", icon: "file-text", group: "study" },
  { id: "stats", label: "学习看板", icon: "chart", group: "study" },
  { id: "library", label: "词库", icon: "grid", group: "manage" },
  { id: "paper", label: "阅读", icon: "file-text", group: "manage" },
  { id: "wrong", label: "错词本", icon: "circle-x", group: "manage" },
];

const MODE_TITLES = {
  review: "学习复习",
  view: "观看单词",
  quiz: "小测",
  sentence: "长难句",
  writing: "写作",
  stats: "学习看板",
  library: "词库",
  paper: "阅读",
  wrong: "错词本",
  import: "导入",
};

const MODE_HINTS = {
  review: "同一个 tab 内分「学习 / 复习」：学习按跟打次数从低到高练薄弱词（选词库+每批词数+批数，跟打完去小测，小测完成即一轮结束）；复习处理到期词与错词",
  view: "浏览词条并直接跟打：Enter 下一张、Shift+Enter 上一张（可在「设置」改键），逐字符反馈拼写",
  quiz: "看中文与例句挖空，写出英文表达；判分结果写入 FSRS 与错词本",
  sentence: "成分拆解 + 英译中练习；练习只自查，不写复习调度",
  writing: "看模板、学结构、练句式、懂思路；选中词/词组先标记分类，再决定是否加入词库",
  stats: "今天学了多少、这周坚持得怎样、长间隔还扛不扛得住；全部只读统计，不改动学习进度",
  library: "查看并整理已导入的卡片",
  paper: "导入 PDF / Word 试卷，或上传外刊文章由 AI 出题；选中生词或句子后打标、入库、做长难句分析",
  wrong: "判分未通过的卡片会自动进入，答对后自动移出",
  import: "支持 Word 表格、CSV、TSV、TXT 导入",
};

const STATE_LABELS = ["新卡", "学习中", "复习中", "重学"];
const RATING_LABELS = { 1: "重来", 2: "困难", 3: "良好", 4: "简单" };

const CATEGORY_META = {
  new: { label: "生词", mark: "N" },
  rare: { label: "熟词僻义", mark: "R" },
  writing: { label: "写作词汇", mark: "W" },
  phrase: { label: "词组", mark: "P" },
  mastered: { label: "熟词", mark: "✓" },
};

// 复习队列每张卡右侧展示「标签」而非到期状态：写作 / 词组 / 生词
const QUEUE_CAT_LABEL = { writing: "写作", phrase: "词组", new: "生词", rare: "生僻", mastered: "熟词" };
function resolveQueueCategory(card) {
  const cat = String(card?.primary_category || "");
  if (QUEUE_CAT_LABEL[cat]) return cat;
  // 没有正经分类时按词形兜底：词组卡 → phrase，其余 → new
  return String(card?.card_kind || "") === "phrase" ? "phrase" : "new";
}

// 分类下拉的唯一数据源：词条编辑器、词库行、筛选栏共用，避免三处各写一份选项漏掉「熟词僻义」
const CATEGORY_OPTIONS = [
  { value: "new", label: "生词" },
  { value: "rare", label: "熟词僻义" },
  { value: "writing", label: "写作词汇" },
  { value: "phrase", label: "词组" },
  { value: "mastered", label: "熟词" },
];
function CategoryOptions({ stats }) {
  return CATEGORY_OPTIONS.map(({ value, label }) => (
    <option key={value} value={value}>
      {label}{stats ? `（${stats[value] ?? 0}）` : ""}
    </option>
  ));
}

const KEYMAP_STORAGE = "openexam:english:keymap";
const DEFAULT_KEYMAP = {
  next: { key: "Enter", shift: false, ctrl: false, alt: false },
  prev: { key: "Enter", shift: true, ctrl: false, alt: false },
  clear: { key: "Escape", shift: false, ctrl: false, alt: false },
};
const KEY_LABELS = { next: "下一张", prev: "上一张", clear: "清空当前卡" };
function loadKeymap() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEYMAP_STORAGE) || "{}");
    return {
      next: { ...DEFAULT_KEYMAP.next, ...(parsed.next || {}) },
      prev: { ...DEFAULT_KEYMAP.prev, ...(parsed.prev || {}) },
      clear: { ...DEFAULT_KEYMAP.clear, ...(parsed.clear || {}) },
    };
  } catch {
    return { ...DEFAULT_KEYMAP };
  }
}
function saveKeymap(keymap) {
  try { localStorage.setItem(KEYMAP_STORAGE, JSON.stringify(keymap)); } catch { /* 忽略 */ }
}

// 阅读与学习偏好：专注模式 / 减少动效 / 阅读字号 / 复习批大小 / 每日新词目标 / 拼写检查，本机记忆
const PREFS_STORAGE = "openexam:english:prefs";
const DEFAULT_PREFS = {
  focusMode: false,
  reducedMotion: false,
  readScale: 1,
  reviewBatch: 20,
  dailyNewGoal: 20,
  // 复习设置：写作词汇（词组+写作词汇，默写）与阅读词汇（生词，中英匹配）各自数量
  writingReviewCount: 10,
  readingReviewCount: 10,
  enableSpellcheck: false,
};
function loadPrefs() {
  try { return { ...DEFAULT_PREFS, ...(JSON.parse(localStorage.getItem(PREFS_STORAGE) || "{}") || {}) }; }
  catch { return { ...DEFAULT_PREFS }; }
}
function savePrefs(prefs) {
  try { localStorage.setItem(PREFS_STORAGE, JSON.stringify(prefs)); } catch { /* 忽略 */ }
}
function matchBinding(event, binding) {
  if (!binding || !binding.key) return false;
  return event.key === binding.key
    && Boolean(event.shiftKey) === Boolean(binding.shift)
    && Boolean(event.ctrlKey) === Boolean(binding.ctrl)
    && Boolean(event.altKey) === Boolean(binding.alt);
}
function bindingLabel(binding) {
  if (!binding || !binding.key) return "未设置";
  const parts = [];
  if (binding.ctrl) parts.push("Ctrl");
  if (binding.alt) parts.push("Alt");
  if (binding.shift) parts.push("Shift");
  const key = binding.key === " " ? "Space" : binding.key === "Escape" ? "Esc" : binding.key;
  parts.push(key);
  return parts.join("+");
}

const WARNING_LABELS = {
  block_chinese: "词块里混入了中文",
  block_duplicate: "词块重复",
  block_not_found: "词块未在表达中找到",
  blocks_mismatch: "词块与表达不一致",
};

const TEMPLATE_TYPE_LABELS = { write: "默写", spell: "拼写", shadow: "跟打", quiz: "小测" };

const FOCUS_PLACEHOLDER_MAP = {
  名词: "noun",
  动词: "verb",
  形容词: "adj.",
  副词: "adv.",
  代词: "pron.",
  短语: "phrase",
  句子: "sentence",
  某人: "sb.",
  某事: "sth.",
  某物: "sth.",
  某地: "somewhere",
  某时: "sometime",
  观点: "view",
  信息: "information",
  内容: "content",
  原因: "reason",
  结果: "result",
  影响: "impact",
  变化: "change",
  发展: "development",
  问题: "issue",
  措施: "measure",
  方式: "way",
  方法: "method",
  情况: "situation",
};

function api() {
  return window.openexam?.translationReview;
}

function formatPhonetic(value) {
  return String(value || "")
    .replace(/^\/|\/$/g, "")
    .replace(/'/g, "ˈ")
    .replace(/:/g, "ː");
}

function formatDue(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const diff = date.getTime() - Date.now();
  if (diff <= 0) return "已到期";
  const hours = diff / 3600000;
  if (hours < 1) return "1 小时内";
  if (hours < 24) return `${Math.round(hours)} 小时后`;
  return `${Math.round(hours / 24)} 天后`;
}

function stateLabel(state) {
  return STATE_LABELS[Number(state) || 0] || "新卡";
}

/** 展示用：把中文占位符转成英文，避免“考点词组”列出现中文 */
function displayFocus(text) {
  let output = String(text || "");
  for (const [zh, en] of Object.entries(FOCUS_PLACEHOLDER_MAP)) {
    output = output.split(zh).join(en);
  }
  return output.replace(/\s+/g, " ").trim();
}

/** 去掉拆卡时写入的〔变体〕括注，避免污染释义/例句中文显示 */
function stripVariantNote(text) {
  return String(text || "").replace(/〔[^〕]*〕/g, "").replace(/\s+/g, " ").trim();
}

/** 词典例句清洗：修复剑桥抓取常见瑕疵——多余空格、标点前空格、被拆开的词（"do ing"→"doing"）、首字母大写。 */
function cleanDictSentence(text) {
  let s = String(text || "").replace(/\s+/g, " ").trim();
  // 只合并「基础词 + 常见词尾碎片」的被拆词（do ing→doing、us ing→using），避免误合 in the 等正常搭配
  s = s.replace(/\b([a-z]{2,})\s(ing|ed|es|ly|er|est|ions?|ations?|ments?|ness|ful|ous)\b/gi, (m, a, b) => ((a + b).length <= 14 ? a + b : m));
  s = s.replace(/\s+([.,;:!?%’'"])/g, "$1");   // 标点前不留空格
  if (s) s = s[0].toUpperCase() + s.slice(1);  // 首字母大写
  return s;
}

/** 小测等紧凑位置使用的简短释义：取首个义项，避免整段词典释义撑满题干。 */
function briefHint(text, max = 42) {
  const value = stripVariantNote(text);
  if (!value) return "";
  if (value.length <= max) return value;
  const head = value.slice(0, max);
  const cut = Math.max(head.lastIndexOf("；"), head.lastIndexOf(";"), head.lastIndexOf("。"), head.lastIndexOf("，"), head.lastIndexOf(","));
  return `${(cut > 8 ? head.slice(0, cut) : head).trim()}…`;
}

/**
 * 词典释义（ECDICT 原始 translation 字段）在紧凑列表里的可读化。
 *
 * 这类释义常被整段塞进 hint_zh：`n. 睡眠, 静止, 昏迷, 麻木, 长眠, 冬眠 vi. 睡觉… vt. 睡`，
 * 多词性连写、义项十来个、还夹着 `[计] DOS 内部命令…` 这种对考研无用的专业义项。
 * 这里按词性切段、每段只留前两个义项、丢掉专业领域段，短释义原样返回。
 */
const HINT_POS_SPLIT_RE = /(?=\b(?:n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int|a|ad)\.\s)/;
const HINT_POS_COUNT_RE = /\b(?:n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int|a|ad)\.\s/g;

function condenseHint(text, { maxLen = 48, perPos = 2, maxPos = 3 } = {}) {
  const raw = stripVariantNote(text);
  if (!raw) return "";

  // 短释义、或只涉及一两个词性时原样返回，避免把本来清爽的自定义释义改坏；
  // 但夹着 [医]/[计] 这类专业领域标记的，即使短也精简掉。
  const posCount = (raw.match(HINT_POS_COUNT_RE) || []).length;
  if (raw.length <= maxLen && posCount <= 2 && !/\[[^\]]*\]/.test(raw)) return raw;

  // 逐词拼接（turn: …;down: …）——只保留前两个词条、每条两个义项
  if (/^[A-Za-z][\w'-]*:/.test(raw)) {
    return raw
      .split(/\s*;\s*/)
      .slice(0, 2)
      .map((seg) => {
        const m = seg.match(/^([A-Za-z][\w'-]*:)\s*(.*)$/);
        if (!m) return seg.slice(0, 20);
        const items = m[2].split(/[,，;；、]/).map((s) => s.trim()).filter(Boolean).slice(0, perPos);
        return `${m[1]} ${items.join(", ")}`.trim();
      })
      .join(" · ");
  }

  // 按 / 或词性标记切段
  const segments = raw
    .split(/\s*\/\s*/)
    .flatMap((seg) => seg.split(HINT_POS_SPLIT_RE))
    .map((seg) => seg.trim())
    .filter(Boolean);

  const kept = [];
  let afterBracket = false; // 刚丢掉 [计]/[医] 段，紧随的说明性片段一并丢弃
  for (const seg of segments) {
    if (/^\[[^\]]*\]/.test(seg)) { afterBracket = true; continue; }
    const m = seg.match(/^((?:n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int|a|ad)\.)\s*(.*)$/);
    if (!m && afterBracket) continue;
    afterBracket = false;
    const label = m ? m[1] : "";
    const body = m ? m[2] : seg;
    const items = body.split(/[,，;；、]/).map((s) => s.trim()).filter(Boolean).slice(0, perPos);
    if (!items.length) continue;
    kept.push(`${label} ${items.join(", ")}`.trim());
    if (kept.length >= maxPos) break;
  }

  const joined = kept.join(" · ");
  if (!joined) return briefHint(raw, maxLen);
  return joined.length > maxLen * 2 ? briefHint(joined, maxLen * 2) : joined;
}

/**
 * 与主进程 quizFilters.isPhraseCard 同口径：只看 focus_en 形态。
 * card_kind / focus_type 在历史数据里几乎全被写成 phrase，不能直接用来贴标签。
 */
function isPhraseFocus(card) {
  const focus = String(card?.focus_en || "").trim();
  if (!focus) return false;
  if (/\s/.test(focus)) return true;
  return /\.{2,}|…|(?:^|[\s(\[])(?:[XY]|sb|sth)(?=$|[\s)\],.;:])/.test(focus);
}

/** 词条类型标签：单词 / 词组 / 句型 */
function cardKindLabel(card) {
  if (!isPhraseFocus(card)) return "单词";
  return String(card?.focus_type || "") === "pattern" ? "句型" : "词组";
}

/**
 * 这张卡还缺什么。与主进程 cardEnrich.issuesOf 同口径，
 * 列表里只用来决定要不要显示 AI 小图标。
 */
/**
 * 卡片缺口以主进程下发的 issues 为准（同一套判定，含「短语不算例句」）。
 * 这里不再自己抄一份规则——抄了就会漂移，图标该出不出的问题就是这么来的。
 *
 * 「缺音标」不挂图标：它不影响小测，真实库里 2400+ 张都缺，
 * 挂上去等于整个列表每行都有个图标，反而看不出真正缺内容的卡。
 */
function cardIssues(card) {
  const list = Array.isArray(card?.issues) ? card.issues : [];
  return list.filter((item) => item !== "缺音标");
}

/** 失败原因压成一行，长解释留在 title 里 */
function shortAiReason(message) {
  const text = String(message || "");
  if (/402|额度|余额|欠费/i.test(text)) return "AI 额度不足";
  if (/429|限流/i.test(text)) return "AI 限流";
  if (/未配置/.test(text)) return "未配置 AI";
  if (/中文没翻出来/.test(text)) return "中文没翻出来";
  if (/没给出可用例句/.test(text)) return "没取到例句";
  if (/短语/.test(text)) return "只取到短语";
  if (/离线|网络/.test(text)) return "网络不可用";
  if (/没给出可用结果/.test(text)) return "AI 无有效结果";
  return "补全失败";
}

/** 卡片旁的 AI 小图标：只在有缺口时出现，点一下让 AI 补齐并复查 */
function CardAiFix({ card, onFixed, className = "" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const issues = cardIssues(card);

  // 成功标记过几秒自己消失，别一直挂在词条旁边
  useEffect(() => {
    if (!done) return undefined;
    const timer = setTimeout(() => setDone(false), 4000);
    return () => clearTimeout(timer);
  }, [done]);

  // 补完就没缺口了 → 图标自己消失；出错时留在原地并给出原因
  if (!issues.length && !error) {
    if (done) return <span className={`tr-ai-fix is-done ${className}`} title="已补全"><Icon name="check" size={13} /></span>;
    return null;
  }

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await window.openexam?.english?.doctor?.action?.({ name: "enrichOne", cardId: card.id });
      if (!response?.success) {
        setError(response?.message || "补全失败");
        return;
      }
      if (!response.repaired) {
        setError(response.message || "AI 没能补出可用内容");
        return;
      }
      setDone(true);
      onFixed?.(response.card, response.after);
    } catch (err) {
      setError(err?.message || "补全失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="tr-ai-fix-wrap">
      <button
        type="button"
        className={`tr-ai-fix ${busy ? "is-busy" : ""} ${error ? "is-error" : ""} ${className}`}
        title={error || `AI 补全：${issues.join("、")}`}
        aria-label={error ? `AI 补全失败：${error}` : `AI 补全（${issues.join("、")}）`}
        disabled={busy}
        onClick={(event) => {
          // 列表行本身是点击进详情，这里不能冒泡
          event.stopPropagation();
          event.preventDefault();
          run();
        }}
      >
        <span aria-hidden="true">{busy ? "◌" : "AI"}</span>
      </button>
      {error ? <span className="tr-ai-fix-err" title={error}>{shortAiReason(error)}</span> : null}
    </span>
  );
}

/** 取固定词块的原样大小写，用于主词展示（不把 Recent 变成 recent） */
function focusWords(card) {
  const text = String(card?.focus_en || "");
  const blocks = Array.isArray(card?.focus_blocks) ? card.focus_blocks : [];
  if (!blocks.length) return displayFocus(text);
  const parts = [];
  let cursor = 0;
  const lower = text.toLowerCase();
  for (const block of blocks) {
    const needle = String(block).toLowerCase();
    const index = lower.indexOf(needle, cursor);
    if (index >= 0) {
      parts.push(text.slice(index, index + String(block).length));
      cursor = index + String(block).length;
    }
  }
  return parts.length ? parts.join(" ") : displayFocus(text);
}

/** 大标题：优先展示可默写的固定词块，避免把 “+ noun” 这类占位符当单词 */
function headlineOf(card) {
  return focusWords(card) || displayFocus(card?.focus_en) || card?.answer_en || "（无标题）";
}

/** 跟打/小测的目标：只练固定词块，占位符不参与拼写 */
function targetOf(card) {
  const blocks = Array.isArray(card?.focus_blocks) ? card.focus_blocks.filter(Boolean) : [];
  if (blocks.length) return blocks.join(" ");
  return focusWords(card) || card?.answer_en || "";
}

const PH_WORD_RE = /^(?:x|y|(?:\+)?(?:noun|n|v|adj|adv|sb|sth)|\.{2,}|…)$/i;
function isPlaceholderWord(word) {
  return PH_WORD_RE.test(String(word || "").trim());
}
/** 卡片 focus 是否含可替换占位符（X / +名词 / ... 等） */
function hasFocusPlaceholder(card) {
  const focus = String(card?.focus_en || "");
  return /(^|\s)(?:x|y|\+\s?(?:noun|n|v|adj|adv|sb|sth)|\.{2,}|…)(?=\s|$)/i.test(focus);
}
function normalizeWordKey(word) {
  return String(word || "").toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
}
function viewTemplateOf(card) {
  let text = displayFocus(card?.focus_en || "");
  text = text.replace(/(?:\.{2,}|…)\s*$/g, "").replace(/\s+/g, " ").trim();
  return text;
}

/** 优先采用例句里该词的实际大小写（如例句 American / 数据 american），无例句或模板卡则保持原样。 */
function canonicalFocus(card) {
  const display = String(card?.display_en || "").trim();
  if (display) return display;
  return String(card?.focus_en || "").trim();
}
/**
 * 观看/跟打展示用 token：固定词块照常打字判分，占位符（X 等）以灰字穿插显示、不参与输入。
 * 仅当模板去掉占位后的固定词序列与 focus_blocks 完全一致时才采用模板，否则退回纯固定词块，避免索引错位。
 */
function buildDisplayTokens(card) {
  const fixedWords = String(targetOf(card) || "").split(/\s+/).filter(Boolean);
  const plain = fixedWords.map((text) => ({ text, ph: false }));
  // 展示用 focus 原文分词，保留原始大小写；跟打仍按 targetOf 判分（忽略大小写）
  const sourceText = hasFocusPlaceholder(card) ? viewTemplateOf(card) : canonicalFocus(card);
  const raw = String(sourceText || "").split(/\s+/).filter(Boolean);
  const tokens = raw.map((text) => ({ text, ph: isPlaceholderWord(text) }));
  const fixedTemplates = tokens.filter((token) => !token.ph);
  if (fixedTemplates.length !== fixedWords.length || !fixedTemplates.length) return plain;
  const templateKeys = fixedTemplates.map((token) => normalizeWordKey(token.text)).filter(Boolean);
  const fixedKeys = fixedWords.map((text) => normalizeWordKey(text)).filter(Boolean);
  if (templateKeys.join(" ") !== fixedKeys.join(" ")) return plain;
  // 固定词优先用原文（保留大小写），仅去掉首尾标点以保证与跟打目标逐字符长度一致（大小写不影响判分）
  let cursor = 0;
  return tokens.map((token) => {
    if (token.ph) return token;
    const fixed = fixedWords[cursor++] || "";
    const trimmed = String(token.text || "").replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, "");
    if (trimmed && trimmed.length === fixed.length && normalizeWordKey(trimmed) === normalizeWordKey(fixed)) {
      return { text: trimmed, ph: false };
    }
    return { text: fixed || trimmed || token.text, ph: false };
  });
}

import { findNeedleRanges, renderRanges } from "../lib/rangeHighlight.js";

function initialLetters(text) {
  return String(text || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join(" ");
}

/** 在例句里高亮目标表达 */
function highlightFocus(text, focus) {
  const source = String(text || "");
  const ranges = findNeedleRanges(source, focus, { wordBoundary: false });
  if (!ranges.length) return source;
  return renderRanges(source, ranges, (chunk, range, index) => <mark key={`m${index}`}>{chunk}</mark>) || source;
}

/** 用匹配锚点高亮例句（支持词形/间隔命中）；无锚点时回退精确匹配 */
function highlightAnchors(text, anchors) {
  const source = String(text || "");
  const raw = (Array.isArray(anchors) ? anchors : [])
    .filter((anchor) => Number.isFinite(anchor?.start) && Number.isFinite(anchor?.end) && anchor.end > anchor.start);
  // 锚点若记录了实际命中的词区间（tokens），只框这些词，避免把词与词之间无关的
  // 部分也高亮（如 issue policies → "issued a series of policies" 里的 a series of）。
  const spans = [];
  for (const anchor of raw) {
    const tokenList = Array.isArray(anchor.tokens) && anchor.tokens.length ? anchor.tokens : null;
    if (tokenList) {
      for (const t of tokenList) {
        if (Number.isFinite(t?.start) && Number.isFinite(t?.end) && t.end > t.start) spans.push({ start: t.start, end: t.end });
      }
    } else {
      spans.push({ start: anchor.start, end: anchor.end });
    }
  }
  spans.sort((left, right) => left.start - right.start);
  if (!source || !spans.length) return null;
  return renderRanges(source, spans, (chunk, range, index) => <mark key={`m${index}`}>{chunk}</mark>);
}

/** 小测：把例句中的目标表达替换成横线 */
function blankSentence(text, focus) {
  const source = String(text || "");
  const needle = String(focus || "").trim();
  if (!source || !needle) return { text: source, blanked: false };
  const index = source.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) return { text: source, blanked: false };
  const blank = "__________";
  return {
    text: source.slice(0, index) + blank + source.slice(index + needle.length),
    blanked: true,
  };
}

/** 小测：按匹配锚点挖空（支持词形/大小写/of 等） */
function blankByAnchors(text, anchors) {
  const source = String(text || "");
  const list = (Array.isArray(anchors) ? anchors : [])
    .filter((anchor) => Number.isFinite(anchor?.start) && Number.isFinite(anchor?.end) && anchor.end > anchor.start)
    .sort((left, right) => right.start - left.start);
  if (!source || !list.length) return { text: source, blanked: false };
  let output = source;
  let count = 0;
  for (const anchor of list) {
    const start = Math.max(0, Math.min(anchor.start, output.length));
    const end = Math.max(start, Math.min(anchor.end, output.length));
    output = output.slice(0, start) + "__________" + output.slice(end);
    count += 1;
  }
  return { text: output, blanked: count > 0 };
}

/** 小测：直接在例句中挖一个空，答案以例句实际词形为准 */
function inlineBlank(text, anchors, focus) {
  const source = String(text || "");
  const list = (Array.isArray(anchors) ? anchors : [])
    .filter((anchor) => Number.isFinite(anchor?.start) && Number.isFinite(anchor?.end) && anchor.end > anchor.start)
    .sort((left, right) => left.start - right.start);
  if (source && list.length) {
    const start = Math.max(0, Math.min(list[0].start, source.length));
    const end = Math.max(start, Math.min(list[0].end, source.length));
    if (end > start) {
      return {
        before: source.slice(0, start),
        answer: source.slice(start, end),
        after: source.slice(end),
        blanked: true,
      };
    }
  }
  const needle = String(focus || "").trim();
  if (source && needle) {
    const at = source.toLowerCase().indexOf(needle.toLowerCase());
    if (at >= 0) {
      return {
        before: source.slice(0, at),
        answer: source.slice(at, at + needle.length),
        after: source.slice(at + needle.length),
        blanked: true,
      };
    }
  }
  return { before: source, answer: "", after: "", blanked: false };
}

function inlinePlaceholder(answer, hint) {
  const words = String(answer || "").split(/\s+/).filter(Boolean);
  if (hint <= 0 || !words.length) return "";
  if (hint === 1) {
    return words.map((word) => "_".repeat(Math.max(1, word.length))).join(" ");
  }
  return words
    .map((word) => `${word.slice(0, 1)}${"_".repeat(Math.max(0, word.length - 1))}`)
    .join(" ");
}


function blankPattern(text) {
  return String(text || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => "_".repeat(Math.max(1, Math.min(word.length, 14))))
    .join("  ");
}

/** 各页面统一的空状态：图标 + 标题 + 说明 + 可选操作 */
function PaneEmpty({ icon = "inbox", title, description = "", actions = null }) {
  return (
    <div className="tw-empty-state">
      <span className="tw-empty-state-icon"><Icon name={icon} size={22} /></span>
      <strong>{title}</strong>
      {description ? <p>{description}</p> : null}
      {actions ? <div className="tw-empty-state-actions">{actions}</div> : null}
    </div>
  );
}

/** W9-d 离线说明：断网时给出明确提示，而不是让 AI 调用只抛一个通用报错。 */
function OfflineNotice({ online }) {
  if (online) return null;
  return (
    <div className="tw-offline-banner" role="status">
      <Icon name="bell" size={14} />
      <span>当前处于离线状态：AI 相关功能暂不可用；本地复习、词库与已加载内容仍可正常使用，联网后自动恢复。</span>
    </div>
  );
}

/** W9-a 首次上手引导卡：没有卡片时展示，提供导入 / 示例 / 设置三条起步路径，可关闭并记住。 */
function OnboardingCard({ onImport, onSample, onSettings, onDismiss, importing = false }) {
  return (
    <section className="tw-onboard-card" role="region" aria-label="新手引导">
      <button type="button" className="tw-onboard-close" onClick={onDismiss} aria-label="关闭新手引导"><Icon name="close" size={14} /></button>
      <div className="tw-onboard-head">
        <span className="tw-onboard-mark" aria-hidden="true">E</span>
        <div>
          <strong>欢迎使用英语学习</strong>
          <p>三步开始：导入词库 → 观看学习 → 复习巩固。还没有词表？可先一键导入内置示例词库，马上体验完整流程。</p>
        </div>
      </div>
      <div className="tw-onboard-actions">
        <button type="button" className="tw-btn tw-btn-primary" onClick={onSample} disabled={importing}>{importing ? "正在导入…" : "一键导入示例词库"}</button>
        <button type="button" className="tw-btn" onClick={onImport}>导入自己的词表</button>
        <button type="button" className="tw-btn tw-btn-ghost" onClick={onSettings}>打开设置</button>
      </div>
    </section>
  );
}

function CategoryBadge({ category }) {
  const meta = CATEGORY_META[category] || CATEGORY_META.new;
  return (
    <span className={`tr-cat tr-cat-${category || "new"}`}>
      <b>{meta.mark}</b>
      {meta.label}
    </span>
  );
}

function ResultBadge({ grade }) {
  if (!grade) return null;
  const map = {
    correct: { text: "正确", tone: "good" },
    partial: { text: "接近，但还不够", tone: "warn" },
    wrong: { text: "需要再练", tone: "bad" },
  };
  const info = map[grade.verdict] || map.wrong;
  return (
    <span className={`tr-badge tr-badge-${info.tone}`}>
      {info.text} · {Math.round((grade.score || 0) * 100)}%
    </span>
  );
}

function DiffLine({ grade }) {
  if (!grade) return null;
  const missing = Array.isArray(grade.missingBlocks) ? grade.missingBlocks : (grade.missing || []);
  const extra = grade.extra || [];
  if (!missing.length && !extra.length) return null;
  return (
    <div className="tr-diff">
      {missing.length > 0 && (
        <div className="tr-diff-row">
          <span className="tr-diff-label">参考答案里有、你漏掉的</span>
          <div className="tr-diff-tokens">
            {missing.map((token, index) => <span key={`m-${index}`} className="tr-token tr-token-missing">{token}</span>)}
          </div>
        </div>
      )}
      {extra.length > 0 && (
        <div className="tr-diff-row">
          <span className="tr-diff-label">你多写 / 写错的</span>
          <div className="tr-diff-tokens">
            {extra.map((token, index) => <span key={`e-${index}`} className="tr-token tr-token-extra">{token}</span>)}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * W7 - 练习答错后的 AI 讲评：先讲解错因（④），再做例句对比（⑤）。
 * 只读，不写库；请求失败时保留错误提示，可换模型重试。
 */
function MistakeCoach({ focus, expected, userAnswer, missing, extra, sentence, example }) {
  const [coach, setCoach] = useState(null);
  const task = useAiTask(async ({ requestId, settings }) => {
    const paper = window.openexam?.translationReview?.paper;
    const expRaw = await paper?.aiExplainMistake?.({ focus, expected, userAnswer, missing, extra, sentence, requestId, settings });
    const exp = expRaw?.data ?? expRaw;
    if (exp && exp.ok === false) return exp;
    let compare = null;
    try {
      const cmpRaw = await paper?.aiCompareExample?.({ focus, expected, userAnswer, example, sentence, requestId, settings });
      const cmp = cmpRaw?.data ?? cmpRaw;
      if (cmp && cmp.ok !== false) compare = cmp;
    } catch { /* 对比失败不影响错因展示 */ }
    setCoach({ reason: exp?.reason || "", tips: exp?.tips || [], compare });
    return { ok: true };
  });

  return (
    <div className="tw-ai-coach" style={{ marginTop: 10 }}>
      {!coach ? (
        <button
          type="button"
          className="tw-btn tw-btn-ghost"
          onClick={() => task.run()}
          disabled={task.state.status === "running"}
        >
          {task.state.status === "running" ? "AI 讲评中…" : "AI 讲评"}
        </button>
      ) : null}
      <AiTaskStatus task={task} label="AI 讲评" compact />
      {coach ? (
        <div style={{ marginTop: 8, padding: "10px 12px", borderRadius: 10, background: "var(--surface-soft, #f6f7f9)", fontSize: 13, lineHeight: 1.6 }}>
          {coach.reason ? <div><b>错因：</b>{coach.reason}</div> : null}
          {coach.tips && coach.tips.length ? (
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              {coach.tips.map((tip, index) => <li key={index}>{tip}</li>)}
            </ul>
          ) : null}
          {coach.compare ? (
            <div style={{ marginTop: 8, borderTop: "1px dashed var(--line, #e5e7eb)", paddingTop: 8 }}>
              {coach.compare.yourVersion ? <div><b>你的句子：</b>{coach.compare.yourVersion}</div> : null}
              {coach.compare.corrected ? <div><b>正确句子：</b>{coach.compare.corrected}</div> : null}
              {coach.compare.note ? <div style={{ color: "var(--muted, #6b7280)" }}>{coach.compare.note}</div> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function TopNav({ prevLabel, nextLabel, onPrev, onNext, center, prevDisabled, nextDisabled }) {
  return (
    <div className="tw-topnav">
      <button type="button" className="tw-topnav-btn" onClick={onPrev} disabled={prevDisabled}>
        <Icon name="chevron-left" size={16} />
        <span className="tw-topnav-label">{prevLabel || "上一张"}</span>
      </button>
      <span className="tw-topnav-center">{center}</span>
      <button type="button" className="tw-topnav-btn tw-topnav-btn-next" onClick={onNext} disabled={nextDisabled}>
        <span className="tw-topnav-label">{nextLabel || "下一张"}</span>
        <Icon name="chevron-right" size={16} />
      </button>
    </div>
  );
}

function BottomBar({ index, total, mode, stats, planned, progress }) {
  const done = stats?.reviewedQuestions ?? stats?.reviewedToday ?? 0;
  return (
    <footer className="tw-statusbar">
      <span className="tw-status-count">{total ? `${Math.min(index + 1, total)} / ${total}` : "0 / 0"}</span>
      <span className="tw-status-mode">{MODE_TITLES[mode] || mode}</span>
      <div className="tw-progress"><i style={{ width: `${progress}%` }} /></div>
      <span>今日 {done} / {planned}</span>
      <span className="tw-spacer" />
      <span>到期 {stats?.dueCount ?? 0}</span>
      <span>正确率 {stats?.accuracy == null ? "—" : `${stats.accuracy}%`}</span>
    </footer>
  );
}

const INSPECTOR_SCROLL_KEY = "studyStudio.english.inspectorScroll.v1";
function readInspectorScrollMap() {
  try { return JSON.parse(window.localStorage.getItem(INSPECTOR_SCROLL_KEY) || "{}") || {}; } catch { return {}; }
}
function writeInspectorScrollMap(map) {
  try { window.localStorage.setItem(INSPECTOR_SCROLL_KEY, JSON.stringify(map)); } catch { /* 忽略 */ }
}

function Inspector({ title, count, items, index, onJump, query, onQuery, emptyText, extra, hasMore, onLoadMore, loadMoreBusy, deckKey = "all" }) {
  const listRef = useRef(null);
  const prevIndexRef = useRef(index);
  const prevFirstIdRef = useRef(items[0]?.id ?? null);
  const prevLenRef = useRef(items.length);
  const savedScrollRef = useRef(0);
  const restoredKeyRef = useRef(null);
  const skipActiveScrollRef = useRef(true);
  const [vp, setVp] = useState({ top: 0, h: 600 });
  const keyword = query.trim().toLowerCase();

  // 监听可视窗口高度，用于虚拟滚动窗口计算
  useEffect(() => {
    const el = listRef.current;
    if (!el) return undefined;
    const update = () => setVp((v) => ({ ...v, h: el.clientHeight }));
    update();
    let ro = null;
    if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(update); ro.observe(el); }
    return () => { if (ro) ro.disconnect(); };
  }, []);

  // 滚动到接近底部时自动补下一页，不必每次手动点「加载更多」
  const handleListScroll = (event) => {
    const list = event.currentTarget;
    savedScrollRef.current = list.scrollTop;
    setVp((v) => ({ ...v, top: list.scrollTop }));
    try { const map = readInspectorScrollMap(); map[deckKey] = list.scrollTop; writeInspectorScrollMap(map); } catch { /* 忽略 */ }
    if (!hasMore || !onLoadMore || loadMoreBusy) return;
    if (list.scrollHeight - list.scrollTop - list.clientHeight <= 160) {
      onLoadMore();
    }
  };
  const rows = React.useMemo(() => items
    .map((item, originalIndex) => ({ item, originalIndex }))
    .filter(({ item }) => {
      if (!keyword) return true;
      const haystack = [headlineOf(item), item.hint_zh, item.prompt_zh, item.tag].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(keyword);
    }), [items, keyword]);

  // 虚拟滚动：只渲染可视区附近的词条，避免已加载成百上千条时 DOM 过大导致打字/滚动卡顿。
  const ROW_H = 52;
  const OVERSCAN = 6;
  const totalRows = rows.length;
  const startIdx = Math.max(0, Math.floor((vp.top || 0) / ROW_H) - OVERSCAN);
  const visCount = Math.ceil(((vp.h || 600) / ROW_H)) + OVERSCAN * 2;
  const endIdx = Math.min(totalRows, startIdx + visCount);
  const visibleRows = rows.slice(startIdx, endIdx);

  // 记忆单词列表滚动位置：每个词库单独保存；首次进入该词库时恢复上次位置（不必从顶部开始），
  // 恢复的这一次不再自动滚到当前词；之后就随「当前词前进（输入正确后）」正常下滑。
  useEffect(() => {
    if (!items.length) return;
    const restoreKey = deckKey + "|" + (items[0]?.id || "");
    if (restoredKeyRef.current === restoreKey) return;
    restoredKeyRef.current = restoreKey;
    skipActiveScrollRef.current = true;
    const list = listRef.current;
    if (!list) return;
    const saved = Number(readInspectorScrollMap()[deckKey] || 0);
    if (saved > 0) {
      list.scrollTop = saved;
      setVp((v) => ({ ...v, top: saved }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckKey, items.length]);

  // 当前词变化时把它滚到列表中部；追加更多词条时保持用户的滚动位置。
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (skipActiveScrollRef.current) { skipActiveScrollRef.current = false; return; }
    const firstId = items[0]?.id ?? null;
    const appended = items.length > prevLenRef.current && firstId === prevFirstIdRef.current;
    const indexChanged = prevIndexRef.current !== index;
    prevLenRef.current = items.length;
    prevFirstIdRef.current = firstId;
    prevIndexRef.current = index;
    if (appended && !indexChanged) {
      if (savedScrollRef.current) list.scrollTop = savedScrollRef.current;
      return;
    }
    const activeRow = rows.findIndex((row) => row.originalIndex === index);
    if (activeRow < 0) return;
    const target = Math.max(0, activeRow * ROW_H - (list.clientHeight - ROW_H) / 2);
    list.scrollTo({ top: target, behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, items, keyword, rows]);

  return (
    <aside className="tw-inspector">
      <div className="tw-inspector-head">
        <strong>{title}</strong>
        {extra || <span className="tw-inspector-count">{count}</span>}
      </div>
      <div className="tw-inspector-search">
        <input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="搜索单词或释义" />
      </div>
      <div className="tw-inspector-list" ref={listRef} onScroll={handleListScroll}>
        {totalRows ? (
          <div className="tw-inspector-virtual" style={{ position: "relative", flex: "0 0 auto", height: totalRows * ROW_H }}>
            {visibleRows.map(({ item, originalIndex }, i) => (
              <button
                key={item.id || originalIndex}
                type="button"
                className={`tw-list-item ${originalIndex === index ? "active" : ""}`}
                style={{ position: "absolute", top: (startIdx + i) * ROW_H, left: 0, right: 0, height: ROW_H, overflow: "hidden" }}
                onClick={() => onJump(originalIndex)}
              >
                <span className="tw-list-idx">{originalIndex + 1}</span>
                <span className="tw-list-main">
                  <span className="tw-list-word">{headlineOf(item)}</span>
                  <span className="tw-list-def">{condenseHint(item.hint_zh || item.prompt_zh) || "—"}</span>
                </span>
                {item.mastered ? (
                  <span className="tw-list-mastery is-mastered" title="熟词 · 不参与小测（Backspace 取消）">熟</span>
                ) : (Number(item.typingCount ?? item.typing_count) > 0 ? (
                  <span className="tw-list-count" title={`跟打 ${Number(item.typingCount ?? item.typing_count)} 次`}>{Number(item.typingCount ?? item.typing_count)}</span>
                ) : null)}
                <span className={`tw-list-dot cat-${item.primary_category || "new"}`} />
              </button>
            ))}
          </div>
        ) : <div className="tw-inspector-empty">{emptyText || "没有匹配的卡片"}</div>}
        {hasMore && onLoadMore ? (
          <button type="button" className="tw-inspector-more" onClick={onLoadMore} disabled={Boolean(loadMoreBusy)}>
            {loadMoreBusy ? "加载中…" : `加载更多（已显示 ${items.length} / ${count}）`}
          </button>
        ) : null}
      </div>
    </aside>
  );
}

/* ---------------------------- 观看单词 ---------------------------- */

const VIEW_POSITION_KEY = "studyStudio.english.viewPosition.v1";

function readViewPositions() {
  try {
    const raw = window.localStorage.getItem(VIEW_POSITION_KEY);
    return raw ? (JSON.parse(raw) || {}) : {};
  } catch {
    return {};
  }
}

function readQuizPosition() {
  return readViewPositions().quiz || null;
}

function writeQuizPosition(value) {
  writeViewPositions({ quiz: value });
}

function writeLastDeckId(value) {
  writeViewPositions({ lastDeckId: value || "" });
}

// 同时写本地缓存（同步读取用）与共享后端（桌面 / 平板读同一份停留记忆）
function persistViewPositions(all) {
  try {
    window.localStorage.setItem(VIEW_POSITION_KEY, JSON.stringify(all));
  } catch { /* 本地存储不可用时忽略 */ }
  try {
    window.openexam?.translationReview?.setViewPosition?.(all);
  } catch { /* 互通不可用时忽略 */ }
}

function writeViewPositions(patch) {
  const all = { ...readViewPositions(), ...patch, savedAt: Date.now() };
  persistViewPositions(all);
  return all;
}

const DICT_SITES = [
  { key: "youdao", label: "有道", url: (word) => `https://dict.youdao.com/result?word=${encodeURIComponent(word)}&lang=en` },
  { key: "cambridge", label: "剑桥", url: (word) => `https://dictionary.cambridge.org/dictionary/english/${encodeURIComponent(word)}` },
  { key: "merriam", label: "Merriam", url: (word) => `https://www.merriam-webster.com/dictionary/${encodeURIComponent(word)}` },
];

function DictionaryLinks({ word }) {
  const text = String(word || "").trim();
  if (!text) return null;
  return (
    <div className="tw-dict-links" aria-label="在线词典">
      {DICT_SITES.map((site) => (
        <button
          key={site.key}
          type="button"
          onClick={() => window.openexam?.app?.openExternal?.(site.url(text))}
        >
          {site.label}
        </button>
      ))}
    </div>
  );
}

/**
 * 在例句里定位挖空范围。
 * 只按 focus 长度截会切在词中间（scold 在 scolded 里只圈出 scold），
 * 这里把同一单词的前后缀一起圈进来。
 */
function locateBlank(text, focus) {
  const source = String(text || "");
  const target = String(focus || "").trim();
  if (!source || !target) return null;
  const at = source.toLowerCase().indexOf(target.toLowerCase());
  if (at < 0) return null;
  let start = at;
  let end = at + target.length;
  while (end < source.length && /[A-Za-z]/.test(source[end])) end += 1;
  while (start > 0 && /[A-Za-z]/.test(source[start - 1])) start -= 1;
  return { start, end };
}

function CardEditor({ card, onClose, onSaved }) {
  const [meaning, setMeaning] = useState(stripVariantNote(card.hint_zh || card.prompt_zh || ""));
  const [example, setExample] = useState(card.answer_en || "");
  const [exampleZh, setExampleZh] = useState(stripVariantNote(card.prompt_zh || ""));
  const [source, setSource] = useState(card.source_ref || "");
  const [category, setCategory] = useState(card.primary_category || "new");
  const [note, setNote] = useState(card.pitfall || "");
  // —— 新增可编辑字段（都能被观看页 / 小测 / 记忆树 / 移动端读到，保存后即时互通）——
  const [pron, setPron] = useState(card.pron || "");
  const [tag, setTag] = useState(card.tag || "");
  const [hintNote, setHintNote] = useState(card.hint_note || "");
  const [displayEn, setDisplayEn] = useState(card.display_en || "");
  // 近义答案（accepted_answers）：不参与小测判分——小测已并入语音听写，只认「听到的原词」。
  // 这里仅作为同义/近义表达的记忆参考，用 chips 增删
  const [accepted, setAccepted] = useState(() => (Array.isArray(card.accepted_answers) ? card.accepted_answers.slice() : []));
  const [accDraft, setAccDraft] = useState("");
  const [pitfallBusy, setPitfallBusy] = useState(false);
  const [pitfallHint, setPitfallHint] = useState("");
  // 一键补全（音标/释义/词性）：读词典缓存，不覆盖已填内容
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoHint, setAutoHint] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [examples, setExamples] = useState([]);
  const [exBusy, setExBusy] = useState(false);
  const [exError, setExError] = useState("");
  const [suggestingId, setSuggestingId] = useState("");
  const [suggestion, setSuggestion] = useState(null);
  const [catBusy, setCatBusy] = useState(false);
  const [catHint, setCatHint] = useState("");
  // 主例句中文：一键用 AI 翻译当前英文例句（同时写入全局按句缓存，其它词库同句复用）
  const [zhBusy, setZhBusy] = useState(false);
  const [zhHint, setZhHint] = useState("");
  // 搭配 · 近义：与观看页同一套推荐表达数据（论文卡可生成/编辑，内置卡可手动补）
  const [recs, setRecs] = useState([]);
  const [recBusy, setRecBusy] = useState(false);
  const [recError, setRecError] = useState("");
  const [recEn, setRecEn] = useState("");
  const [recZh, setRecZh] = useState("");
  const isPaperCard = card?.source_type === "paper" || card?.sourceType === "paper" || card?.origin === "paper";

  // W7 - 例句生成接入统一 AI 体验：进度 / 取消 / 失败重试 + 换模型
  const genTask = useAiTask(async ({ requestId, settings }) => {
    const raw = await api().paper.exampleGenerate({ focusEn: card.focus_en, hintZh: meaning, requestId, settings });
    const data = raw?.data ?? raw;
    if (data?.ok === false) return data;
    if (data?.exampleEn) setExample(data.exampleEn);
    if (data?.exampleZh) setExampleZh(data.exampleZh);
    return data;
  });
  const aiGenExample = () => { if (genTask.state.status === "running") return; genTask.run(); };

  const aiClassify = async () => {
    if (catBusy) return;
    setCatBusy(true);
    setCatHint("");
    try {
      const raw = await api().paper.exampleCategory({ focusEn: card.focus_en, hintZh: meaning });
      const data = raw?.data ?? raw;
      if (data?.ok === false) { setCatHint(data.message || "AI 分类失败"); return; }
      if (data?.category) { setCategory(data.category); setCatHint(`AI 建议：${data.reason || data.category}`); }
    } catch (err) {
      setCatHint(err?.message || "AI 分类失败");
    } finally {
      setCatBusy(false);
    }
  };

  // 一键补全：读内置词典（音标/词性/释义），只填空位、不覆盖用户已填内容
  const autoFill = async () => {
    if (autoBusy) return;
    setAutoBusy(true);
    setAutoHint("");
    try {
      const raw = await api().paper.wordInfo({ word: card.focus_en || "", withDef: false });
      const data = raw?.data ?? raw;
      if (!data || data.ok === false) { setAutoHint("词典未查到该词"); return; }
      let filled = 0;
      if (!pron.trim() && data.phoneticDisplay) { setPron(data.phoneticDisplay); filled += 1; }
      const gloss = String(data.translation || "").trim();
      if (gloss && (!meaning.trim() || meaning.trim() === String(card.hint_zh || "").trim())) {
        const pos = String(data.pos || "").trim();
        setMeaning(pos ? `${pos}. ${gloss}` : gloss);
        filled += 1;
      }
      setAutoHint(filled ? `已补全 ${filled} 项，保存后生效` : "词典信息已齐，无需补全");
    } catch (err) {
      setAutoHint(err?.message || "获取词典信息失败");
    } finally {
      setAutoBusy(false);
    }
  };

  // AI 生成避坑提醒（只填输入框，保存后落库）
  const aiPitfall = async () => {
    if (pitfallBusy) return;
    if (!String(card.focus_en || "").trim()) { setPitfallHint("缺少词条"); return; }
    setPitfallBusy(true);
    setPitfallHint("");
    try {
      const raw = await api().paper.suggestPitfall({ focusEn: card.focus_en, hintZh: meaning, exampleEn: example });
      const data = raw?.data ?? raw;
      if (data?.ok === false) { setPitfallHint(data.message || "AI 生成失败"); return; }
      if (data?.pitfall) { setNote(data.pitfall); setPitfallHint("已生成，保存卡片后生效"); }
      else setPitfallHint("AI 未给出提醒");
    } catch (err) {
      setPitfallHint(err?.message || "AI 生成失败");
    } finally {
      setPitfallBusy(false);
    }
  };

  // 近义答案 chips：增 / 删
  const addAccepted = () => {
    const v = String(accDraft || "").trim();
    if (!v) return;
    setAccepted((prev) => {
      if (prev.some((x) => String(x).toLowerCase() === v.toLowerCase())) return prev;
      return [...prev, v].slice(0, 12);
    });
    setAccDraft("");
  };
  const removeAccepted = (value) => setAccepted((prev) => prev.filter((x) => String(x) !== String(value)));

  // 用 AI 翻译当前主例句 → 填进中文输入框（不直接落库，随「保存卡片」一起存）
  const aiTranslateExample = async () => {
    const text = String(example || "").replace(/\s+/g, " ").trim();
    if (!text) { setZhHint("先填写英文例句"); return; }
    if (zhBusy) return;
    setZhBusy(true);
    setZhHint("");
    try {
      const raw = await api().paper.exampleTranslate({ items: [{ en: text }], word: card.focus_en || "" });
      const data = raw?.data ?? raw;
      const arr = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
      const zh = String((arr[0] && arr[0].zh) || "").trim();
      if (zh) { setExampleZh(zh); setZhHint("已生成译文，保存卡片后生效"); }
      else setZhHint("暂未获得译文（AI 未配置或例句过长）");
    } catch (err) {
      setZhHint(err?.message || "翻译失败");
    } finally {
      setZhBusy(false);
    }
  };

  // —— 搭配 · 近义：与观看页共用 card_recommendations（按 focus 跨词库共享）——
  const loadRecs = async () => {
    try {
      const raw = await api().paper.recommendList({ cardId: card.id, focusKey: card.focus_en || "" });
      const data = raw?.data ?? raw;
      setRecs(Array.isArray(data?.items) ? data.items : []);
    } catch { setRecs([]); }
  };
  useEffect(() => { loadRecs(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [card.id]);
  const recAct = async (run) => {
    setRecBusy(true);
    setRecError("");
    try {
      const raw = await run();
      const data = raw?.data ?? raw;
      if (data && data.ok === false) { setRecError(data.message || "操作失败"); return; }
      await loadRecs();
    } catch (err) {
      setRecError(err?.message || "操作失败");
    } finally {
      setRecBusy(false);
    }
  };
  const genRecs = () => recAct(() => api().paper.recommendGenerate({ cardId: card.id }));
  const addRec = () => {
    const en = recEn.trim();
    if (!en) return;
    recAct(async () => {
      const r = await api().paper.recommendAdd({ cardId: card.id, focusKey: card.focus_en || "", en, zh: recZh.trim() });
      setRecEn(""); setRecZh("");
      return r;
    });
  };

  const save = async (event) => {
    event.preventDefault();
    if (!meaning.trim()) {
      setError("释义不能为空");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await window.openexam?.translationReview?.updateCard?.({
        cardId: card.id,
        hintZh: meaning,
        exampleZh,
        exampleEn: example,
        sourceRef: source,
        category,
        note,
        pron,
        tag,
        acceptedAnswers: accepted,
        hintNote,
        displayEn,
      });
      if (!response || response.ok === false) throw new Error(response?.message || "保存失败");
      onSaved?.();
      onClose?.();    } catch (err) {
      setError(err?.message || "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const paperApi = () => window.openexam?.translationReview?.paper;
  const loadExamples = async () => {
    try {
      const res = await paperApi()?.exampleList?.({ cardId: card.id });
      const data = res?.data ?? res;
      const rest = Array.isArray(data) ? data : (data?.items || data?.list || []);
      // 后端把主例句单独放在 primary 里，只取 items 会「一条都看不到」，新增也就像没反应
      const primary = !Array.isArray(data) && data?.primary ? data.primary : null;
      const merged = primary
        ? [primary, ...(Array.isArray(rest) ? rest : []).filter((item) => item && item.id !== primary.id)]
        : (Array.isArray(rest) ? rest : []);
      // 老例句行没存译文时，用卡片上的例句中文兜底显示，保存后写回例句库
      const primaryRow = merged.find((item) => item && item.isPrimary);
      if (primaryRow && !String(primaryRow.translation || "").trim() && card.prompt_zh) {
        primaryRow.translation = stripVariantNote(card.prompt_zh);
      }
      setExamples(merged);
    } catch { setExamples([]); }
  };
  useEffect(() => { loadExamples(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [card.id]);
  const updateEx = (id, field, value) => setExamples((prev) => prev.map((ex) => (ex.id === id ? { ...ex, [field]: value } : ex)));
  const autoBlank = (ex) => {
    const span = locateBlank(String(ex.__text ?? ex.text ?? ""), card.focus_en);
    if (!span) { setExError("例句中未找到目标表达，请手动填写起止位置"); return; }
    setExamples((prev) => prev.map((item) => (item.id === ex.id ? { ...item, __bs: span.start, __be: span.end } : item)));
  };
  const saveExample = async (ex) => {
    setExBusy(true);
    setExError("");
    try {
      const alt = String(ex.__alt ?? (Array.isArray(ex.altAnswers) ? ex.altAnswers.join(",") : ""))
        .split(/[,，]/).map((item) => item.trim()).filter(Boolean);
      const text = String(ex.__text ?? ex.text ?? "").trim();
      if (!text) { setExError("例句不能为空"); return; }
      const translation = String(ex.__zh ?? ex.translation ?? "");
      const bs = Number(ex.__bs ?? ex.blankStart);
      const be = Number(ex.__be ?? ex.blankEnd);
      const hasBlank = Number.isFinite(bs) && Number.isFinite(be) && be > bs;

      // 新增的草稿行还没有落库：先建例句，再补挖空位置，避免拿主例句文本去 upsert 被当成重复
      if (ex.__draft) {
        const res = await paperApi()?.exampleAdd?.({ cardId: card.id, focus: card.focus_en || "", text, translation });
        const created = res?.data ?? res;
        if (created && created.ok === false) throw new Error(created.message || "新增失败");
        const exampleId = created?.exampleId || created?.example?.id;
        if (exampleId && (hasBlank || alt.length)) {
          await paperApi()?.exampleUpdate?.({
            exampleId, text, translation, altAnswers: alt,
            ...(hasBlank ? { blankStart: bs, blankEnd: be } : {}),
          });
        }
        await loadExamples();
        return;
      }

      const payload = { exampleId: ex.id, text, translation, altAnswers: alt };
      if (hasBlank) {
        payload.blankStart = bs;
        payload.blankEnd = be;
      }
      const res = await paperApi()?.exampleUpdate?.(payload);
      if (res && res.ok === false) throw new Error(res.message || "保存失败");
      await loadExamples();
    } catch (err) { setExError(err?.message || "保存失败"); } finally { setExBusy(false); }
  };
  const removeExample = async (ex) => {
    if (ex.__draft) { setExamples((prev) => prev.filter((item) => item.id !== ex.id)); return; }
    if (!window.confirm?.("删除该例句？")) return;
    setExBusy(true);
    setExError("");
    try { await paperApi()?.exampleDelete?.({ exampleId: ex.id }); await loadExamples(); }
    catch (err) { setExError(err?.message || "删除失败"); } finally { setExBusy(false); }
  };
  // 新增走本地草稿：直接写库会撞上「同词条 + 同文本」去重，用户看到的就是点了没反应
  const addExample = (preset) => {
    setExError("");
    setSuggestion(null);
    setExamples((prev) => [{
      id: `draft-${Date.now()}`,
      text: "",
      translation: "",
      altAnswers: [],
      __draft: true,
      ...preset,
    }, ...prev]);
  };
  // 空题库时用主例句起一条草稿：例句本来就在卡片上，让用户从零敲一遍太别扭
  const seedFromPrimary = () => {
    const text = String(example || card.answer_en || "").trim();
    if (!text) { setExError("卡片还没有主例句，先在上面填写"); return; }
    const span = locateBlank(text, card.focus_en);
    addExample({
      text,
      translation: String(exampleZh || card.prompt_zh || "").trim(),
      ...(span ? { __bs: span.start, __be: span.end } : {}),
    });
  };

  const suggestAlt = async (ex) => {
    setExBusy(true);
    setExError("");
    setSuggestingId(ex.id);
    try {
      const res = await paperApi()?.exampleSuggest?.({ exampleId: ex.id });
      const data = res?.data ?? res;
      if (data && data.ok === false) {
        setExError(data.message || "AI 生成失败");
        setSuggestion(null);
        return;
      }
      setSuggestion({ exampleId: ex.id, candidates: Array.isArray(data?.candidates) ? data.candidates : [] });
    } catch (err) {
      setExError(err?.message || "AI 生成失败");
    } finally {
      setExBusy(false);
      setSuggestingId("");
    }
  };
  const applySuggestion = (ex, text) => {
    setExamples((prev) => prev.map((item) => {
      if (item.id !== ex.id) return item;
      const current = String(item.__alt ?? (Array.isArray(item.altAnswers) ? item.altAnswers.join(", ") : ""));
      return { ...item, __alt: [current, text].filter(Boolean).join(", ") };
    }));
    setSuggestion(null);
  };

  // —— 把「推荐表达」与「近义答案」按“是否用到目标词”拆成「搭配·用法」和「近义·同义」——
  const splitWord = displayEn.trim() || card.focus_en || card.headword || "";
  const collocRecs = recs.filter((r) => expressionUsesWord(splitWord, r.en));
  const synonymRecs = recs.filter((r) => !expressionUsesWord(splitWord, r.en));
  const acceptedColloc = accepted.filter((a) => expressionUsesWord(splitWord, a));
  const acceptedSynonym = accepted.filter((a) => !expressionUsesWord(splitWord, a));

  return (
    <form className="tw-card-editor" onSubmit={save}>
      <header className="tw-ed-head">
        <div className="tw-ed-head-main">
          <div className="tw-ed-title">{displayEn.trim() || card.focus_en || card.headword || "未命名词条"}</div>
          <div className="tw-ed-sub">
            <input
              className="tw-input tw-ed-pron-input"
              value={pron}
              onChange={(event) => setPron(event.target.value)}
              placeholder="音标，如 /ˈwɜːd/"
              title="音标：观看页与小测题面都会显示；可点右侧「词典补全」自动填"
            />
            <span className="tw-ed-dot" />
            <span>{CATEGORY_META[category]?.label || "生词"}</span>
            <button type="button" className="tw-btn tw-btn-ghost tw-ed-autofill" disabled={autoBusy} onClick={autoFill} title="从内置词典补全音标/释义（不覆盖已填内容）">{autoBusy ? "补全中…" : "词典补全"}</button>
          </div>
          {autoHint ? <div className="tw-ed-tip">{autoHint}</div> : null}
        </div>
        <span className="tw-ed-badge">编辑中</span>
      </header>

      <section className="tw-ed-section">
        <div className="tw-ed-section-head">
          <h4 className="tw-ed-label">中文释义</h4>
          <span className="tw-ed-tip">词条上方显示的大字</span>
        </div>
        <input className="tw-input" value={meaning} onChange={(event) => setMeaning(event.target.value)} placeholder="例如：v. 擦亮；润色" />
      </section>

      <section className="tw-ed-section">
        <div className="tw-ed-section-head">
          <h4 className="tw-ed-label">主例句</h4>
          <span className="tw-ed-tip">观看页与整句默写用这一句</span>
          <button type="button" className="tw-btn tw-btn-ghost" style={{ marginLeft: "auto", fontSize: 12, padding: "2px 8px" }} disabled={genTask.state.status === "running"} onClick={aiGenExample}>{genTask.state.status === "running" ? "生成中…" : "AI 生成例句"}</button>
        </div>
        <AiTaskStatus task={genTask} label="例句生成" compact />
        <textarea className="tw-input tw-ed-textarea" rows={3} value={example} onChange={(event) => setExample(event.target.value)} placeholder="英文例句（没有现成例句可点右上角 AI 生成）" />
        <div className="tw-ed-zh-row">
          <input
            className="tw-input tw-ed-gap"
            value={exampleZh}
            onChange={(event) => setExampleZh(event.target.value)}
            placeholder="例句中文翻译（小测题面显示在这句英文下面）"
          />
          <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" disabled={zhBusy} onClick={aiTranslateExample} title="用 AI 翻译上面的英文例句，填进中文框">{zhBusy ? "翻译中…" : "AI 翻译"}</button>
        </div>
        {zhHint ? <span className="tw-ed-tip">{zhHint}</span> : null}
        <div className="tw-ed-meta-row">
          <span>{example.trim() ? `${example.trim().split(/\s+/).length} 词` : "未填写"}</span>
        </div>
      </section>

      <div className="tw-ed-grid">
        <label className="tw-ed-field">来源
          <input className="tw-input" value={source} title={source || ""} onChange={(event) => setSource(event.target.value)} placeholder="出处标记（可留空）" />
          <span className="tw-ed-tip">论文卡用于回溯源文件，一般无需修改</span>
        </label>
        <label className="tw-ed-field">分类
          <div style={{ display: "flex", gap: 6 }}>
            <select className="tw-input" value={category} onChange={(event) => setCategory(event.target.value)} style={{ flex: 1 }}>
              <CategoryOptions />
            </select>
            <button type="button" className="tw-btn tw-btn-ghost" disabled={catBusy} onClick={aiClassify}>{catBusy ? "…" : "AI 分类"}</button>
          </div>
          {catHint ? <span className="tw-ed-tip">{catHint}</span> : null}
        </label>
        <label className="tw-ed-field">标签
          <input className="tw-input" value={tag} onChange={(event) => setTag(event.target.value)} placeholder="如：写作核心 / B 尽量会拼写" />
          <span className="tw-ed-tip">词库第一栏按标签归类、筛选也用它</span>
        </label>
      </div>

      <div className="tw-ed-field">
        <div className="tw-ed-section-head" style={{ marginBottom: 4 }}>
          <span className="tw-ed-label-inline">避坑提醒</span>
          <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" style={{ marginLeft: "auto" }} disabled={pitfallBusy} onClick={aiPitfall}>{pitfallBusy ? "生成中…" : "AI 生成避坑"}</button>
        </div>
        <input className="tw-input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="可选，例如：注意与 polish up 区分 / 拼写别漏 -ish" />
        {pitfallHint ? <span className="tw-ed-tip">{pitfallHint}</span> : null}
      </div>

      {/* 搭配 · 用法：词典短语搭配（含目标词）＋ 用到目标词的推荐表达、近义答案 */}
      <section className="tw-ed-section">
        <div className="tw-ed-section-head">
          <h4 className="tw-ed-label">搭配 · 用法</h4>
          <span className="tw-ed-tip">含目标词的固定搭配 / 常用短语，与观看页同源</span>
          {isPaperCard ? (
            <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" style={{ marginLeft: "auto" }} disabled={recBusy} onClick={genRecs}>{recBusy ? "处理中…" : "AI 生成"}</button>
          ) : null}
        </div>
        {recError ? <div className="tw-error">{recError}</div> : null}
        <div className="tw-ed-rec-list">
          {collocRecs.length || acceptedColloc.length ? (
            <>
              {collocRecs.map((item) => (
                <span key={item.id} className={`tw-chip tw-rec${item.status === "pending" ? " is-pending" : ""}`}>
                  <span className="tw-rec-en">{item.en}</span>
                  {item.zh ? <span className="tw-rec-zh">{item.zh}</span> : null}
                  {item.status === "pending" ? (
                    <button type="button" className="tw-rec-op" disabled={recBusy} onClick={() => recAct(() => api().paper.recommendConfirm({ id: item.id }))}>确认</button>
                  ) : null}
                  <button type="button" className="tw-rec-op" disabled={recBusy} onClick={() => recAct(() => api().paper.recommendDelete({ id: item.id }))} aria-label={`删除 ${item.en}`}>×</button>
                </span>
              ))}
              {acceptedColloc.map((item, i) => (
                <span key={`acc-col-${item}-${i}`} className="tw-chip tw-rec tw-acc-chip">
                  <span className="tw-rec-en">{item}</span>
                  <button type="button" className="tw-rec-op" onClick={() => removeAccepted(item)} aria-label={`删除 ${item}`}>×</button>
                </span>
              ))}
            </>
          ) : <span className="tw-muted">暂无，可手动添加或点 AI 生成</span>}
        </div>
        <div className="tw-ed-rec-add">
          <input className="tw-input" value={recEn} onChange={(e) => setRecEn(e.target.value)} placeholder="含目标词的表达（如 grow up）" />
          <input className="tw-input" value={recZh} onChange={(e) => setRecZh(e.target.value)} placeholder="中文说明（可选）" />
          <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" disabled={recBusy || !recEn.trim()} onClick={addRec}>添加</button>
        </div>
      </section>

      {/* 近义 · 同义：替换目标词的推荐表达 ＋ 近义答案（accepted_answers，仅记忆参考，不参与小测判分） */}
      <section className="tw-ed-section">
        <div className="tw-ed-section-head">
          <h4 className="tw-ed-label">近义 · 同义 <span className="tw-ed-count">{synonymRecs.length + acceptedSynonym.length}</span></h4>
          <span className="tw-ed-tip">换个词表达同义。小测为语音听写，只认听到的原词，这里的近义答案不参与判分，仅供记忆参考</span>
        </div>
        <div className="tw-ed-rec-list">
          {synonymRecs.map((item) => (
            <span key={item.id} className={`tw-chip tw-rec${item.status === "pending" ? " is-pending" : ""}`}>
              <span className="tw-rec-en">{item.en}</span>
              {item.zh ? <span className="tw-rec-zh">{item.zh}</span> : null}
              {item.status === "pending" ? (
                <button type="button" className="tw-rec-op" disabled={recBusy} onClick={() => recAct(() => api().paper.recommendConfirm({ id: item.id }))}>确认</button>
              ) : null}
              <button type="button" className="tw-rec-op" disabled={recBusy} onClick={() => recAct(() => api().paper.recommendDelete({ id: item.id }))} aria-label={`删除 ${item.en}`}>×</button>
            </span>
          ))}
          {acceptedSynonym.map((item, i) => (
            <span key={`acc-syn-${item}-${i}`} className="tw-chip tw-rec tw-acc-chip">
              <span className="tw-rec-en">{item}</span>
              <button type="button" className="tw-rec-op" onClick={() => removeAccepted(item)} aria-label={`删除 ${item}`}>×</button>
            </span>
          ))}
          {!synonymRecs.length && !acceptedSynonym.length ? <span className="tw-muted">暂无，可添加同义/可替换答案</span> : null}
        </div>
        <div className="tw-ed-rec-add">
          <input className="tw-input" value={accDraft} onChange={(e) => setAccDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addAccepted(); } }} placeholder="近义答案（回车添加，如 increase）" />
          <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" disabled={!accDraft.trim()} onClick={addAccepted}>添加</button>
        </div>
      </section>

      <section className="tw-ed-section tw-example-manager">
        <div className="tw-ed-section-head">
          <h4 className="tw-ed-label">例句题库
            <span className="tw-ed-count">{examples.length}</span>
          </h4>
          <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" onClick={() => addExample()} disabled={exBusy}>＋ 新增例句</button>
        </div>
        <p className="tw-ed-tip tw-ed-tip-block">小测从这里随机抽句挖空；挖空位置点「按目标词定位」自动算。</p>
        {exError ? <div className="tw-error">{exError}</div> : null}
        {examples.length ? examples.map((ex, index) => (
          <article key={ex.id} className={`tw-ed-ex${ex.__draft ? " is-draft" : ""}`}>
            <header className="tw-ed-ex-head">
              <span className="tw-ed-ex-index">#{index + 1}</span>
              {ex.isPrimary ? <span className="tw-ed-ex-tag">主例句</span> : null}
              {ex.__draft ? <span className="tw-ed-ex-tag is-new">未保存</span> : null}
              <span className="tw-ed-spacer" />
              <button type="button" className="tw-ed-icon-btn" onClick={() => removeExample(ex)} disabled={exBusy}>{ex.__draft ? "丢弃" : "删除"}</button>
            </header>
            <textarea
              className="tw-input tw-ed-textarea"
              rows={2}
              placeholder="英文例句"
              value={ex.__text ?? ex.text ?? ""}
              onChange={(event) => updateEx(ex.id, "__text", event.target.value)}
            />
            <input
              className="tw-input tw-ed-gap"
              placeholder="中文翻译"
              value={ex.__zh ?? ex.translation ?? ""}
              onChange={(event) => updateEx(ex.id, "__zh", event.target.value)}
            />
            <div className="tw-ed-blank-row">
              <span className="tw-ed-mini-label">挖空</span>
              <input type="number" min={0} className="tw-ed-num" value={ex.__bs ?? ex.blankStart ?? ""} onChange={(event) => updateEx(ex.id, "__bs", event.target.value)} />
              <span className="tw-ed-arrow">→</span>
              <input type="number" min={0} className="tw-ed-num" value={ex.__be ?? ex.blankEnd ?? ""} onChange={(event) => updateEx(ex.id, "__be", event.target.value)} />
              <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" onClick={() => autoBlank(ex)}>按目标词定位</button>
            </div>
            {(() => {
              const previewText = String(ex.__text ?? ex.text ?? "");
              const bs = Number(ex.__bs ?? ex.blankStart);
              const be = Number(ex.__be ?? ex.blankEnd);
              if (!previewText) return null;
              if (!(Number.isFinite(bs) && Number.isFinite(be) && be > bs)) {
                return <div className="tw-ed-preview is-empty">挖空预览：未设置</div>;
              }
              return (
                <div className="tw-ed-preview">
                  {previewText.slice(0, bs)}<mark>{previewText.slice(bs, be)}</mark>{previewText.slice(be)}
                </div>
              );
            })()}
            <input
              className="tw-input tw-ed-gap"
              placeholder="例句同义表达（逗号分隔，仅参考；语音听写只认原词）"
              value={ex.__alt ?? (Array.isArray(ex.altAnswers) ? ex.altAnswers.join(", ") : "")}
              onChange={(event) => updateEx(ex.id, "__alt", event.target.value)}
            />
            <footer className="tw-ed-ex-actions">
              <button type="button" className="tw-btn tw-btn-primary tw-btn-sm" onClick={() => saveExample(ex)} disabled={exBusy}>{ex.__draft ? "保存例句" : "保存该例句"}</button>
              <button
                type="button"
                className="tw-btn tw-btn-ghost tw-btn-sm"
                onClick={() => suggestAlt(ex)}
                disabled={exBusy || ex.__draft}
                title={ex.__draft ? "先保存例句，再让 AI 给同义表达" : ""}
              >
                {suggestingId === ex.id ? "AI 生成中…" : "AI 建议同义"}
              </button>
            </footer>
            {suggestion && suggestion.exampleId === ex.id ? (
              <div className="tw-ed-candidates">
                <span className="tw-hint" style={{ marginRight: 4 }}>AI 同义建议（点即采纳）：</span>
                {suggestion.candidates.length
                  ? suggestion.candidates.map((cand, i) => (
                    <button key={`${cand.text}-${i}`} type="button" className="tw-btn tw-btn-ghost tw-btn-sm" title={cand.reason || ""} onClick={() => applySuggestion(ex, cand.text)}>+ {cand.text}</button>
                  ))
                  : <span className="tw-hint">AI 未给出候选</span>}
                <button type="button" className="tw-ed-icon-btn" style={{ marginLeft: "auto" }} onClick={() => setSuggestion(null)}>弃用</button>
              </div>
            ) : null}
          </article>
        )) : (
          <div className="tw-ed-empty">
            <p className="tw-ed-empty-text">题库还是空的，小测会退回用主例句整句默写。</p>
            <div className="tw-ed-empty-actions">
              {example.trim() ? <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" onClick={seedFromPrimary}>用主例句起一条</button> : null}
              <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" onClick={() => addExample()}>＋ 新增例句</button>
            </div>
          </div>
        )}
      </section>

      <details className="tw-ed-advanced" open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
        <summary className="tw-ed-advanced-sum">
          高级 · 展示形 / 释义补充
          <span className="tw-ed-tip">不改也能用，进阶可调</span>
        </summary>
        <label className="tw-ed-field">展示形（display_en）
          <input className="tw-input" value={displayEn} onChange={(event) => setDisplayEn(event.target.value)} placeholder={card.focus_en || "留空则显示词条原样"} />
          <span className="tw-ed-tip">卡片大字/列表/移动端优先显示这个，可保留大小写、连字符写法</span>
        </label>
        <label className="tw-ed-field">释义补充（hint_note）
          <input className="tw-input" value={hintNote} onChange={(event) => setHintNote(event.target.value)} placeholder="可选，补充语境/用法，如：多用于正式文体" />
          <span className="tw-ed-tip">供记忆树/分类辅助展示，不替代主释义</span>
        </label>
      </details>

      {error ? <div className="tw-error">{error}</div> : null}
      <div className="tw-card-editor-actions">
        <button type="submit" className="tw-btn tw-btn-primary" disabled={busy}>{busy ? "保存中…" : "保存卡片"}</button>
        <button type="button" className="tw-btn tw-btn-ghost" onClick={onClose} disabled={busy}>取消</button>
      </div>
    </form>
  );
}

function BrowsePane({ cards, index, setIndex, loading, onReload, onToggleStar, onJumpProvenance, keymap = DEFAULT_KEYMAP, onToggleMastered, readScale = 1, onAdjustRead, onCardGreen, offset = 0, total = 0, onPrev, onNext, onFirst, onLast, onRandom, deckName = "全部词库" }) {
  const [showRelation, setShowRelation] = useState(false);
  const [editing, setEditing] = useState(false);
  const [typedWords, setTypedWords] = useState([]);
  const [wordIndex, setWordIndex] = useState(0);
  const typedWordsRef = useRef([]);
  const wordIndexRef = useRef(0);
  const [imeActive, setImeActive] = useState(false);
  // 盲读：临时遮住中文释义与例句译文，做自我检测（原「隐藏中文」与盲读重复，已合并为「盲读」）
  const [blind, setBlind] = useState(false);
  const toggleBlind = () => setBlind((v) => !v);
  // 复制词条 / 例句：成功给 Toast 反馈
  const copyText = async (text, label) => {
    const value = String(text || "").trim();
    if (!value) { toastBus.warn(`没有可复制的${label}`); return; }
    try { await navigator.clipboard.writeText(value); toastBus.success(`已复制${label}`); }
    catch { toastBus.error("复制失败，请手动选择文本"); }
  };
  const [soundOn, setSoundOn] = useState(() => { try { return window.localStorage.getItem("openexam:view:sound") !== "0"; } catch { return true; } });
  const [fxOn, setFxOn] = useState(() => { try { return window.localStorage.getItem("openexam:view:fx") !== "0"; } catch { return true; } });
  const [greenPop, setGreenPop] = useState(false);
  const soundRef = useRef(true); soundRef.current = soundOn;
  const fxRef = useRef(true); fxRef.current = fxOn;
  const toggleSound = () => setSoundOn((value) => {
    const next = !value;
    try { window.localStorage.setItem("openexam:view:sound", next ? "1" : "0"); } catch { /* 忽略 */ }
    if (next) primeAudio();
    return next;
  });
  const toggleFx = () => setFxOn((value) => {
    const next = !value;
    try { window.localStorage.setItem("openexam:view:fx", next ? "1" : "0"); } catch { /* 忽略 */ }
    return next;
  });
  const [wordInfo, setWordInfo] = useState(null);
  const navAtRef = useRef(0);
  const shiftTimerRef = useRef(0);
  const cardRef = useRef(null);
  const scrollRef = useRef(null);
  const autoTokenRef = useRef(0);
  const greenFiredRef = useRef("");
  const firstMountRef = useRef(true);
  const detailsCacheRef = useRef({ key: null, node: null });
  const editRef = useRef(false);
  const relationRef = useRef(false);
  const card = cards[index] || null;
  // 内置词典：一次 IPC 同时拿「音标/词性」与「英英释义/例句/短语搭配」，避免对同一词重复调用两次 wordInfo（性能）。
  // 卡片与词库信息互通——卡片没有例句/推荐表达时用缓存顶上。
  // 注意：必须放在 card 声明之后，否则依赖数组里的 card?.id 会在 card 初始化前求值（TDZ: Cannot access before initialization）。
  const [dictExtras, setDictExtras] = useState(null);
  // 词典例句的中文译文：内置裸卡的词典例句本来只有英文（剑桥解析只抓英文），
  // 这里按句懒加载 AI 译文并本地缓存，key=清洗后的英文句（同一句只翻一次，跨单词/词库共享）。
  const [dictZh, setDictZh] = useState({});
  const dictZhRef = useRef({});
  dictZhRef.current = dictZh;
  const dictZhInflight = useRef(new Set());
  // 该词所属的全部词库（同词共享同一张卡：一个词可能同时收录在多本词库）
  const [cardDecks, setCardDecks] = useState([]);
  // 词根 / 同根词 / 易混词：复用「单词地图（记忆树）」的关系数据，以预览模式取（不落拓展词、不写主缓存）
  const [family, setFamily] = useState(null);
  // 卡片内编辑保存后，让「搭配 · 近义」等子组件重新拉取同源数据（编辑器与观看页数据互通）
  const [recRefresh, setRecRefresh] = useState(0);
  // 当前正在浏览的词库名（用于从胶囊列表里排除，避免「考研词汇」既作当前库又重复出现在列表里）
  const curDeckName = deckName && deckName !== "全部词库" ? deckName : "";
  const otherDecks = cardDecks.filter((d) => d.name !== curDeckName);
  useEffect(() => {
    const id = card?.id;
    setCardDecks([]);
    if (!id) return undefined;
    let alive = true;
    api?.()?.cardDecks?.({ cardId: id }).then((resp) => {
      if (!alive) return;
      const data = resp?.data ?? resp;
      setCardDecks(Array.isArray(data?.decks) ? data.decks : (Array.isArray(data) ? data : []));
    }).catch(() => { /* 归属词库拿不到不阻断 */ });
    return () => { alive = false; };
  }, [card?.id]);
  // 词根 / 同根词 / 易混词：轻量取记忆树的关系数据（preview=true 只读，不落拓展词）
  useEffect(() => {
    const id = card?.id;
    setFamily(null);
    const treeApi = api()?.tree?.get;
    if (!id || !treeApi) return undefined;
    let alive = true;
    treeApi({ cardId: id, preview: true }).then((resp) => {
      if (!alive) return;
      const data = resp?.data ?? resp;
      if (!data || data.ok === false || !data.tree) return;
      const branches = Array.isArray(data.tree.branches) ? data.tree.branches : [];
      const take = (type) => (branches.find((b) => b.type === type)?.items) || [];
      const kinItems = take("kin")
        .filter((it) => it && it.text && String(it.text).toLowerCase() !== String(card?.focus_en || "").toLowerCase())
        .slice(0, 10)
        .map((it) => ({ text: it.text, gloss: it.gloss || "", cardId: it.cardId || "", isExtension: Boolean(it.isExtension) }));
      const confusableItems = take("confusable")
        .filter((it) => it && it.text)
        .slice(0, 8)
        .map((it) => ({ text: it.text, gloss: it.gloss || "", note: it.note || "", cardId: it.cardId || "", isExtension: Boolean(it.isExtension) }));
      const rootWord = data.tree.rootWord && data.tree.rootWord.text ? data.tree.rootWord.text : "";
      const rootGloss = data.tree.rootWord && data.tree.rootWord.gloss ? data.tree.rootWord.gloss : "";
      if (!kinItems.length && !confusableItems.length) { setFamily(null); return; }
      setFamily({ rootWord, rootGloss, kin: kinItems, confusable: confusableItems });
    }).catch(() => { /* 取不到关系不阻断观看 */ });
    return () => { alive = false; };
  }, [card?.id, card?.focus_en]);
  useEffect(() => {
    // 统一用 targetOf（可默写词块/焦点词）作查词键，音标与例句/短语用同一个词，避免两套结果不一致
    const word = String(targetOf(card) || card?.focus_en || card?.answer_en || "").trim();
    const paperApi = api()?.paper?.wordInfo;
    setWordInfo(null);
    setDictExtras(null);
    if (!card || !word || !paperApi || !/^[A-Za-z][A-Za-z'’\-,.;:?!() ]*$/.test(word)) return undefined;
    let alive = true;
    paperApi({ word, withDef: true, cardId: card.id, focusKey: card?.focus_en || "" }).then((resp) => {
      if (!alive) return;
      const data = resp && resp.ok === false ? null : (resp?.data ?? resp);
      if (!data || data.ok === false) { setWordInfo(null); setDictExtras(null); return; }
      setWordInfo(data);
      setDictExtras({
        examples: Array.isArray(data.examples) ? data.examples : [],
        collocations: Array.isArray(data.collocations) ? data.collocations : [],
        sharedExample: data.sharedExample || null,
      });
    }).catch(() => { if (alive) { setWordInfo(null); setDictExtras(null); } });
    return () => { alive = false; };
  }, [card?.id, card?.focus_en, card?.answer_en]);
  // 词典例句缺中文时按句懒加载 AI 译文（只对当前卡真正会展示的 2~3 句，成本可控；译一次永久缓存）。
  useEffect(() => {
    const list = dictExtras?.examples || [];
    if (!list.length) return undefined;
    const w = String(targetOf(card) || card?.focus_en || "").toLowerCase();
    if (!w) return undefined;
    const stem = w.length >= 4 ? w.slice(0, Math.max(4, w.length - 2)) : w;
    const relevant = (s) => {
      const low = String(s || "").toLowerCase();
      return low.includes(w) || (stem.length >= 4 && low.includes(stem));
    };
    const texts = list
      .map((ex) => cleanDictSentence(typeof ex === "string" ? ex : (ex.en || "")))
      .filter((s) => s && s.length >= 12 && s.length <= 200 && relevant(s))
      .slice(0, 3)
      .filter((s) => !dictZhRef.current[s] && !dictZhInflight.current.has(s));
    if (!texts.length) return undefined;
    const paperApi = api()?.paper?.exampleTranslate;
    if (!paperApi) return undefined;
    let alive = true;
    texts.forEach((s) => dictZhInflight.current.add(s));
    paperApi({ items: texts.map((en) => ({ en })), word: w })
      .then((resp) => {
        if (!alive) return;
        const data = resp?.data ?? resp;
        const arr = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
        if (!arr.length) return;
        const add = {};
        for (const item of arr) {
          const en = cleanDictSentence(typeof item === "string" ? item : (item && (item.text || item.en)));
          const zh = String((item && item.zh) || "").trim();
          if (en && zh) add[en] = zh;
        }
        if (Object.keys(add).length) setDictZh((prev) => ({ ...prev, ...add }));
      })
      .catch(() => { /* 翻译失败静默，例句照常显示英文 */ })
      .finally(() => { texts.forEach((s) => dictZhInflight.current.delete(s)); });
    return () => { alive = false; };
  }, [dictExtras, card?.id, card?.focus_en]);
  // 全局位置：当前窗口起始 offset + 窗口内下标，用于进度显示与跨窗口翻页
  const totalCount = total || cards.length;
  const globalIndex = offset + index;
  cardRef.current = card;
  editRef.current = editing;
  relationRef.current = showRelation;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [card?.id]);

  useEffect(() => {
    typedWordsRef.current = [];
    wordIndexRef.current = 0;
    setTypedWords([]);
    setWordIndex(0);
    greenFiredRef.current = "";
  }, [card?.id]);

  // 进入某词条即发音（首次挂载不响，避免一打开就出声）
  useEffect(() => {
    if (!card?.id) return;
    if (firstMountRef.current) {
      firstMountRef.current = false;
      return;
    }
    autoTokenRef.current += 1;
    speakText(targetOf(card));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.id]);

  // 全部打绿后二次发音，播完自动跳下一词条（手动跳转/编辑/浮窗会中断）
  useEffect(() => {
    if (!card?.id || editing || showRelation) return;
    const words = String(targetOf(card) || "").split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const allGreen = words.every((w, i) => String(typedWords[i] || "").toLowerCase() === w.toLowerCase());
    if (!allGreen || greenFiredRef.current === card.id) return;
    greenFiredRef.current = card.id;
    if (soundRef.current) playLevelUp();
    if (fxRef.current) { setGreenPop(true); window.setTimeout(() => setGreenPop(false), 460); }
    // 跟打全绿：落库「本轮已跟背」（不写 FSRS）
    try {
      const totalTokens = words.reduce((sum, w) => sum + w.length, 0);
      window.openexam?.translationReview?.quiz?.recordTyping?.({
        cardId: card.id,
        hitRatio: 1,
        targetTokens: totalTokens,
        correctTokens: totalTokens,
      })?.catch?.(() => { /* 落库失败不打断跟打 */ });
    } catch { /* 忽略 */ }
    // 学习模式：每张卡「跟打全绿」时通知外层累计本批进度（用于「去小测」判定）
    if (onCardGreen) onCardGreen(card.id);
    const token = ++autoTokenRef.current;
    speakText(targetOf(card), {
      onEnd: () => {
        if (autoTokenRef.current !== token) return;
        if (editRef.current || relationRef.current) return;
        if (index < cards.length - 1) setIndex(index + 1);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typedWords, card?.id, editing, showRelation, index, cards.length, keymap]);

  // 观看页直接跟打：字母逐字符反馈；Enter 前进、Backspace 后退
  useEffect(() => {
    const step = (delta) => setIndex((prev) => Math.min(cards.length - 1, Math.max(0, prev + delta)));
    const stopHold = () => {
      if (navAtRef.current) {
        clearInterval(navAtRef.current);
        navAtRef.current = 0;
      }
    };
    const onKeyDown = (event) => {
      if (showRelation) return;
      // 中文输入法组合态：提示切换英文（无法可靠自动切换系统输入法）
      if (event.isComposing || event.key === "Process") {
        setImeActive(true);
        return;
      }
      const element = event.target;
      const tag = (element?.tagName || "").toLowerCase();
      if (["input", "textarea", "select"].includes(tag) || element?.isContentEditable) return;
      // 编辑卡片时不响应翻页/跟打快捷键，避免误切词条把正在编辑的内容丢掉
      if (editRef.current) return;

      // 自定义键位（设置面板可改，默认 Enter 下一张、Shift+Enter 上一张、Esc 清空）
      if (matchBinding(event, keymap.next)) {
        if (event.repeat) return;
        autoTokenRef.current += 1;
        stopSpeaking();
        if (tag === "button" || tag === "a") element?.blur?.();
        event.preventDefault();
        stopHold();
        step(1);
        return;
      }
      if (matchBinding(event, keymap.prev)) {
        if (event.repeat) return;
        stopSpeaking();
        if (tag === "button" || tag === "a") element?.blur?.();
        event.preventDefault();
        stopHold();
        step(-1);
        return;
      }

      // 方向键 / Home / End：上一张、下一张、首张、末张（键名长度>1，不与逐字符跟打冲突）
      if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
        if (event.repeat) return;
        autoTokenRef.current += 1;
        stopSpeaking();
        if (tag === "button" || tag === "a") element?.blur?.();
        event.preventDefault();
        stopHold();
        if (event.key === "ArrowLeft") step(-1);
        else if (event.key === "ArrowRight") step(1);
        else if (event.key === "Home") setIndex(0);
        else setIndex(cards.length - 1);
        return;
      }

      const words = String(targetOf(cardRef.current) || "").split(/\s+/).filter(Boolean);
      const commitWords = (next, nextIndex) => {
        typedWordsRef.current = next;
        setTypedWords(next);
        if (typeof nextIndex === "number" && nextIndex !== wordIndexRef.current) {
          wordIndexRef.current = nextIndex;
          setWordIndex(nextIndex);
        }
      };

      if (matchBinding(event, keymap.clear)) {
        event.preventDefault();
        commitWords([], 0);
        return;
      }
      // 自定义键未命中时忽略系统组合键，避免与复制/快捷键冲突
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      // 空格：进入下一个词（不滚动、不翻页；空格不写入内容）
      if (event.key === " ") {
        event.preventDefault();
        if (tag === "button" || tag === "a") element?.blur?.();
        if (wordIndexRef.current < words.length - 1) {
          commitWords(typedWordsRef.current, wordIndexRef.current + 1);
        }
        return;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        const index = wordIndexRef.current;
        const next = [...typedWordsRef.current];
        // 本卡还没开始跟打：Backspace 作为「标记已熟」快捷切换（熟 > 次数，不自动置位）
        const hasTyped = next.some((word) => String(word || "").length > 0);
        if (!hasTyped && typeof onToggleMastered === "function" && cardRef.current) {
          onToggleMastered(cardRef.current);
          return;
        }
        const current = next[index] || "";
        if (current.length > 0) {
          next[index] = current.slice(0, -1);
          commitWords(next);
        } else if (index > 0) {
          const previous = next[index - 1] || "";
          next[index - 1] = previous.slice(0, -1);
          commitWords(next, index - 1);
        }
        return;
      }
      if (event.key.length === 1 && event.key !== " " && !/[\u4e00-\u9fa5]/.test(event.key)) {
        const wanted = String(targetOf(cardRef.current) || "");
        const allowed = /[a-z0-9'’\-.,;:?!()/]/.test(event.key) || wanted.includes(event.key);
        if (!allowed) return;
        event.preventDefault();
        setImeActive(false);
        const index = wordIndexRef.current;
        const targetWord = words[index] || "";
        const current = typedWordsRef.current[index] || "";
        if (current.length >= targetWord.length) return;
        const expectedChar = targetWord[current.length] || "";
        const matched = expectedChar && expectedChar.toLowerCase() === event.key.toLowerCase();
        if (soundRef.current) { if (matched) playKey(); else playError(); }
        const next = [...typedWordsRef.current];
        next[index] = current + event.key;
        commitWords(next);
      }
    };
    const onKeyUp = (event) => {

      if (event.key === "Enter") stopHold();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      if (shiftTimerRef.current) {
        clearTimeout(shiftTimerRef.current);
        shiftTimerRef.current = 0;
      }
      stopHold();
      // 离开视图模式时停止仍在播放的读音，并作废自动翻页回调
      stopSpeaking();
      autoTokenRef.current += 1;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [showRelation, cards.length, setIndex, keymap, onToggleMastered]);

  if (!card) {
    if (loading) {
      return (
        <div className="tw-pane tw-pane-view">
          <div className="tw-skeleton" aria-busy="true" aria-label="正在载入词库">
            <div className="tw-skeleton-line tw-skeleton-lg" />
            <div className="tw-skeleton-line tw-skeleton-md" />
            <div className="tw-skeleton-line tw-skeleton-sm" />
            <div className="tw-skeleton-block" />
            <div className="tw-skeleton-line tw-skeleton-md" />
            <div className="tw-skeleton-block" />
          </div>
        </div>
      );
    }
    return (
      <div className="tw-pane tw-pane-empty">
        <PaneEmpty
          icon="book-open"
          title="这个词库还没有卡片"
          description="先去「导入」导入一份词表；导入后会自动出现在这里。"
          actions={(
            <button type="button" className="tw-btn" onClick={onReload} disabled={loading}>
              刷新词库
            </button>
          )}
        />
      </div>
    );
  }

  const term = headlineOf(card);
  const target = targetOf(card);
  const pattern = displayFocus(card.focus_en);
  const wordSize = term.length > 34 ? 28 : term.length > 22 ? 34 : 42;
  // 把「例句 / 推荐 / 长难句 / 笔记 / 改判」等重内容记忆化：
  // 打字时 typedWords 变化只重渲染词头与 TypingText，不再整块重渲染下面的重组件，
  // 否则卡片越往后内容越多，逐字符输入就会卡顿。
  const extrasSig = dictExtras ? `${dictExtras.examples.length}:${dictExtras.collocations.length}:${dictExtras.sharedExample?.text || ''}:${Object.keys(dictZh).length}` : '';
  let cardDetails = detailsCacheRef.current.key === `${card.id}|${card.updated_at || ''}|${extrasSig}|${recRefresh}` ? detailsCacheRef.current.node : null;
  if (!cardDetails) {
    const detailsKey = `${card.id}|${card.updated_at || ''}|${extrasSig}|${recRefresh}`;
    cardDetails = (() => {
    const acceptedKeys = new Set((card.accepted_answers || []).map((text) => String(text).trim().toLowerCase()));
    // 优先使用导入时带中文注释的推荐表达；旧数据回退到 alternatives_en。
    // 注意：中文说明只取条目自身的 zh，绝不用卡片整词释义（hint_zh）兜底——否则每条近义表达都会贴同一个释义，造成串味。
    const recommendedSource = Array.isArray(card.recommendations) && card.recommendations.length
      ? card.recommendations
      : String(card.alternatives_en || "")
        .split("/")
        .map((text) => text.trim())
        .filter(Boolean)
        .filter((text) => !acceptedKeys.has(text.toLowerCase()))
        .map((text) => ({ en: text, zh: "" }));
    const recommendations = recommendedSource
      .map((item) => ({ en: item.en, zh: item.zh || "" }))
      .filter((item) => item.en);
    // 短语搭配＝词典给的固定搭配（只读）；与推荐/近义表达在合并区里统一去重、统一 chip 样式。
    const dictCollocations = (dictExtras?.collocations || [])
      .map((c) => ({ en: String(c.phrase || c.en || "").trim(), zh: String(c.zh || "").trim() }))
      .filter((item) => item.en);
    const tgt = targetOf(card);
    const ttl = headlineOf(card);
    return (
      <>
        <section className="tw-section">
          <div className="tw-section-title">
            例句
          </div>
          {(() => {
            // 例句按「单词」统一：优先展示该词的规范例句（同词在各词库显示同一句）；
            // 暂无规范例句时才退回本卡 answer_en / 词典例句。三种来源统一用 .tw-sentence 卡片样式。
            const canonical = dictExtras?.sharedExample || null;
            if (canonical && canonical.text) {
              const canonicalText = cleanDictSentence(canonical.text);
              return (
                <div className="tw-sentence">
                  <p className="tw-sentence-en">
                    {highlightFocus(canonicalText, tgt || ttl)}
                    <button type="button" className="tw-sound tw-sentence-sound" onClick={() => speakText(canonicalText)} aria-label="朗读例句" title="朗读例句"><Icon name="volume" size={14} /></button>
                  </p>
                  {canonical.zh ? <p className="tw-sentence-zh">{canonical.zh}</p> : null}
                </div>
              );
            }
            // answer_en 若只是词条本身（内置词库常见），不是真正的例句，跳过改用词典例句
            const answerIsRealExample = card.answer_en
              && String(card.answer_en).trim().toLowerCase() !== String(tgt || ttl || "").trim().toLowerCase()
              && /\s/.test(String(card.answer_en).trim());
            if (answerIsRealExample) {
              const answerText = cleanDictSentence(card.answer_en);
              return (
                <div className="tw-sentence">
                  <p className="tw-sentence-en">
                    {highlightAnchors(answerText, card.example_match?.anchors)
                      || highlightFocus(answerText, tgt || ttl)}
                    <button type="button" className="tw-sound tw-sentence-sound" onClick={() => speakText(answerText)} aria-label="朗读例句" title="朗读例句"><Icon name="volume" size={14} /></button>
                  </p>
                  {stripVariantNote(card.prompt_zh) ? <p className="tw-sentence-zh">{stripVariantNote(card.prompt_zh)}</p> : null}
                </div>
              );
            }
            if ((dictExtras?.examples || []).length) {
              // 词典例句也用同一套 .tw-sentence 卡片样式，首句额外带朗读按钮；文本经清洗修复断词/标点。
              // 只保留含目标词、长度合适的句子，避免堆叠 4 条跑题残句。
              const w = String(tgt || ttl || "").toLowerCase();
              const cleanEx = (dictExtras.examples || [])
                .map((ex) => cleanDictSentence(typeof ex === "string" ? ex : (ex.en || "")))
                .filter((s) => s && s.length >= 12 && s.length <= 200 && (s.toLowerCase().includes(w) || (w.length >= 4 && s.toLowerCase().includes(w.slice(0, Math.max(4, w.length - 2))))))
                .slice(0, 3);
              const list = cleanEx.length ? cleanEx : (dictExtras.examples || []).map((ex) => cleanDictSentence(typeof ex === "string" ? ex : (ex.en || ""))).filter(Boolean).slice(0, 3);
              return (list.map((text, i) => {
                // 中文：优先用后端随 wordInfo 带回的缓存译文，其次用前端懒加载译好的
                const rawEntry = (dictExtras.examples || []).find((ex) => cleanDictSentence(typeof ex === "string" ? ex : (ex.en || "")) === text);
                const zh = (rawEntry && typeof rawEntry !== "string" && rawEntry.zh) || dictZh[text] || "";
                return (
                  <div className="tw-sentence" key={`dict-ex-${i}`}>
                    <p className="tw-sentence-en">
                      {highlightFocus(text, tgt || ttl)}
                      {i === 0 ? <button type="button" className="tw-sound tw-sentence-sound" onClick={() => speakText(text)} aria-label="朗读例句" title="朗读例句"><Icon name="volume" size={14} /></button> : null}
                    </p>
                    {zh ? <p className="tw-sentence-zh">{zh}</p> : null}
                  </div>
                );
              }));
            }
            return <div className="tw-muted">暂无例句</div>;
          })()}
          <ExampleProvenance
            source={card.example_source}
            status={card.example_source_status}
            paperId={card.example_paper_id}
            paragraphId={card.example_paragraph_id}
            exampleText={card.example_en}
            onJump={onJumpProvenance}
          />
          <ExampleList cardId={card.id} onJump={onJumpProvenance} />
        </section>

        {/* 词根 · 同根词 · 易混词：与「单词地图（记忆树）」同源，以 chips 形式并入观看页 */}
        {family && (family.kin.length || family.confusable.length) ? (
          <section className="tw-section tw-family">
            <div className="tw-section-title">词根 · 同根词 · 易混词</div>
            {family.rootWord ? (
              <div className="tw-family-root">
                <span className="tw-family-root-label">词根</span>
                <span className="tw-family-root-text">{family.rootWord}</span>
                {family.rootGloss ? <span className="tw-family-root-gloss">{family.rootGloss}</span> : null}
              </div>
            ) : null}
            {family.kin.length ? (
              <div className="tw-family-row">
                <span className="tw-family-label">同根词</span>
                <div className="tw-family-chips">
                  {family.kin.map((item, i) => (
                    <button
                      type="button"
                      key={`kin-${item.text}-${i}`}
                      className="tw-chip tw-family-chip"
                      title={`${item.text}${item.gloss ? ` · ${item.gloss}` : ""}`}
                      onClick={() => copyText(item.text, "单词")}
                    >
                      <span className="tw-family-en">{item.text}</span>
                      {item.gloss ? <span className="tw-family-zh">{item.gloss}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {family.confusable.length ? (
              <div className="tw-family-row">
                <span className="tw-family-label is-warn">易混词</span>
                <div className="tw-family-chips">
                  {family.confusable.map((item, i) => (
                    <button
                      type="button"
                      key={`conf-${item.text}-${i}`}
                      className="tw-chip tw-family-chip is-confusable"
                      title={`${item.text}${item.gloss ? ` · ${item.gloss}` : ""}${item.note ? ` · ${item.note}` : ""}`}
                      onClick={() => copyText(item.text, "单词")}
                    >
                      <span className="tw-family-en">{item.text}</span>
                      {item.gloss ? <span className="tw-family-zh">{item.gloss}</span> : null}
                      {item.note ? <span className="tw-family-note">{item.note}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <button type="button" className="tw-family-more" onClick={() => setShowRelation(true)}>打开单词地图 →</button>
          </section>
        ) : null}

        {/* 搭配与近义：拆成「搭配 · 用法」（含目标词）与「近义 · 同义」（替换目标词）两块，按是否用到目标词归类 */}
        <CollocationRecSection
          card={card}
          dictCollocations={dictCollocations}
          recommendations={recommendations}
          onReload={onReload}
          refreshToken={recRefresh}
        />

        {card.pitfall ? (
          <section className="tw-section tw-row">
            <div className="tw-row-label">避坑提醒</div>
            <div className="tw-row-body tw-pitfall">{card.pitfall}</div>
          </section>
        ) : null}

        <details className="tw-more">
          <summary>更多 · 长难句 / 记忆树 / 笔记 / 改判</summary>
          <div className="tw-more-body">
            <SentenceBreakdown cardId={card.id} />
            <NoteEditor cardId={card.id} focusKey={card.focus_en || ""} />
            <OverrideBar cardId={card.id} />
            <button type="button" className="tw-btn" onClick={() => setShowRelation(true)}>打开记忆树</button>
          </div>
        </details>
      </>
    );
    })();
    detailsCacheRef.current = { key: detailsKey, node: cardDetails };
  }

  return (
    <div className={`tw-pane tw-pane-view${blind ? " is-blind-zh" : ""}`}>
      <style>{`@keyframes fxEmerge{from{opacity:0;transform:translateY(4px) scale(.86)}to{opacity:1;transform:none}} .tw-typed-track.is-fx .tw-typed-char{animation:fxEmerge .26s ease both} .tw-typed-char{transition:color .12s ease} @keyframes fxGreenPop{0%{transform:scale(1)}45%{transform:scale(1.06)}100%{transform:scale(1)}} .tw-word.is-green-pop{animation:fxGreenPop .45s ease} .tw-typed-word.is-ph{margin:0 .12em} .tw-typed-word.is-ph .tw-typed-char.is-ph{color:#9ca3af;font-style:italic;opacity:.85} .tw-sentence-en.is-blind{color:transparent;text-shadow:0 0 7px rgba(205,205,210,.6);-webkit-text-fill-color:transparent;user-select:none} .tw-sentence-en.is-blind input,.tw-sentence-en.is-blind textarea{-webkit-text-fill-color:initial;color:#e5e7eb;text-shadow:none} .tw-sentence-en.is-blind .tw-quiz-fallback-label,.tw-sentence-en.is-blind .tw-quiz-fallback-zh{-webkit-text-fill-color:initial;color:#9ca3af;text-shadow:none}`}</style>
      <TopNav
        prevLabel={cards[index - 1] ? headlineOf(cards[index - 1]) : ""}
        nextLabel={cards[index + 1] ? headlineOf(cards[index + 1]) : ""}
        onPrev={() => { if (editing) return; autoTokenRef.current += 1; stopSpeaking(); if (onPrev) onPrev(); else setIndex(Math.max(0, index - 1)); }}
        onNext={() => { if (editing) return; autoTokenRef.current += 1; stopSpeaking(); if (onNext) onNext(); else setIndex(Math.min(cards.length - 1, index + 1)); }}
        prevDisabled={editing || (onPrev ? globalIndex <= 0 : index <= 0)}
        nextDisabled={editing || (onNext ? globalIndex >= totalCount - 1 : index >= cards.length - 1)}
        center={card.tag || "未分类"}
      />

      <div className="tw-view-progress">
        <button
          type="button"
          className="tw-progress-edge"
          onClick={() => { if (editing) return; autoTokenRef.current += 1; stopSpeaking(); if (onFirst) onFirst(); else setIndex(0); }}
          disabled={editing || globalIndex <= 0}
          title="跳到第一张（Home）"
          aria-label="跳到第一张"
        >«</button>
        <div
          className="tw-progress-track"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={Math.max(1, totalCount)}
          aria-valuenow={globalIndex + 1}
        >
          <div className="tw-progress-fill" style={{ width: `${totalCount ? Math.round(((globalIndex + 1) / totalCount) * 100) : 0}%` }} />
        </div>
        <span className="tw-progress-text">第 {globalIndex + 1} / 共 {totalCount}</span>
        <button
          type="button"
          className="tw-progress-edge"
          onClick={() => { if (editing) return; autoTokenRef.current += 1; stopSpeaking(); if (onRandom) onRandom(); else if (cards.length > 1) setIndex(Math.floor(Math.random() * cards.length)); }}
          disabled={editing || totalCount <= 1}
          title="随机一张"
          aria-label="随机一张"
        ><Icon name="layers" size={13} /></button>
        <button
          type="button"
          className="tw-progress-edge"
          onClick={() => { if (editing) return; autoTokenRef.current += 1; stopSpeaking(); if (onLast) onLast(); else setIndex(cards.length - 1); }}
          disabled={editing || globalIndex >= totalCount - 1}
          title="跳到最后一张（End）"
          aria-label="跳到最后一张"
        >»</button>
      </div>

      <div className="tw-scroll" ref={scrollRef}>
        <div className="tw-word-head">
          <div className="tw-hero-meta">
            {/* 词库单词栏：当前词库 + 该词同时收录的其它词库（同词共享同一张卡，一处进度全局同步） */}
            <div className="tw-deckstrip" aria-label="词库单词栏">
              <span className="tw-deckstrip-label"><Icon name="layers" size={13} /><span>词库</span></span>
              <span className={`tw-deckstrip-cur${curDeckName ? " is-on" : ""}`} title="当前词库">{deckName || "全部词库"}</span>
              {otherDecks.length ? (
                <span className="tw-deckstrip-list" title="该词同时收录于这些词库，共享同一张卡片与复习进度">
                  {otherDecks.map((d) => (
                    <span key={d.id} className={`tw-deckpill${d.source === "owner" ? " is-owner" : ""}`} title={d.source === "owner" ? "主词库" : "同时收录"}>{d.name}</span>
                  ))}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className={`tw-star ${card.starred ? "is-on" : ""}`}
              onClick={() => onToggleStar?.(card)}
              aria-pressed={Boolean(card.starred)}
              title={card.starred ? "取消收藏（移出积累本）" : "加入积累本"}
            >
              {card.starred ? <Icon name="star-filled" size={17} /> : <Icon name="star" size={17} />}
            </button>
          </div>

          <div className="tw-hero-main">
            <div className="tw-word-phon">
              {(() => {
                // 短语卡会拿到逐词音标（"develop /…/ · the /…/ · …"），整体居中、允许换行但不抢戏
                const parts = String(wordInfo?.phoneticDisplay || "").split(" · ").map((item) => item.trim()).filter(Boolean);
                if (!parts.length) {
                  return <span className="tw-phonetic is-empty">{cardKindLabel(card)}</span>;
                }
                const shown = parts.slice(0, 4);
                return (
                  <>
                    {shown.map((part, partIndex) => <span className="tw-phonetic" key={`${partIndex}-${part}`}>{part}</span>)}
                    {parts.length > shown.length ? <span className="tw-phonetic is-empty">+{parts.length - shown.length}</span> : null}
                  </>
                );
              })()}
              {wordInfo?.pos ? <span className="tw-pos">{wordInfo.pos}</span> : null}
              <button type="button" className="tw-sound tw-word-sound" onClick={() => { autoTokenRef.current += 1; speakText(target || term); }} aria-label="朗读目标表达" title="朗读"><Icon name="volume" size={14} /></button>
            </div>
            <h1 className={`tw-word tw-word-typing${greenPop ? " is-green-pop" : ""}`} style={{ fontSize: wordSize }}>
              <TypingText tokens={buildDisplayTokens(card)} typedWords={typedWords} wordIndex={wordIndex} fxOn={fxOn} />
            </h1>
            {pattern && pattern !== term ? <div className="tw-word-pattern">句型：{pattern}</div> : null}
            <div className="tw-word-def">{blind ? <span className="tw-word-def-blind">盲读中 · 点「退出盲读」恢复</span> : (stripVariantNote(card.hint_zh || card.prompt_zh) || "—")}</div>
            <div className="tw-word-chips">
              {card.primary_category && card.primary_category !== "new" ? <CategoryBadge category={card.primary_category} /> : null}
              {card.tag ? <span className="tw-chip">{card.tag}</span> : null}
              {Number(card.state) !== 0 ? <span className="tw-chip">{stateLabel(card.state)}</span> : null}
              {card.queueKind ? <span className="tw-chip is-new">{card.queueKind === "new" ? "新卡" : "到期复习"}</span> : null}
            </div>
            <DictionaryLinks word={target || term} />
          </div>

          <div className="tw-hero-actions">
            <div className="tw-view-toolbar">
              <button type="button" className="tw-tool-btn" onClick={toggleSound} aria-pressed={soundOn} title="打字音效开关">
                <Icon name={soundOn ? "bell" : "bell-off"} size={14} />
                <span>{soundOn ? "音效开" : "音效关"}</span>
              </button>
              <button type="button" className="tw-tool-btn" onClick={toggleFx} aria-pressed={fxOn} title="打字动效开关">
                <Icon name={fxOn ? "sparkles" : "sparkles-off"} size={14} />
                <span>{fxOn ? "动效开" : "动效关"}</span>
              </button>
              <button
                type="button"
                className={`tw-tool-btn ${card.mastered ? "is-on" : ""}`}
                onClick={() => onToggleMastered?.(card)}
                aria-pressed={Boolean(card.mastered)}
                title={card.mastered ? "取消熟词标记" : "标记为熟词（不再进入学习与复习）"}
              >
                <Icon name="check" size={14} />
                <span>{card.mastered ? "已熟" : "标为熟词"}</span>
              </button>
              <button type="button" className="tw-tool-btn" onClick={toggleBlind} aria-pressed={blind} title="盲读：遮住中文释义与例句译文，自我检测">
                <Icon name={blind ? "eye-off" : "eye"} size={14} />
                <span>{blind ? "退出盲读" : "盲读"}</span>
              </button>
              <button type="button" className="tw-tool-btn" onClick={() => copyText(target || term, "词条")} title="复制词条">
                <Icon name="file-text" size={14} />
                <span>复制词条</span>
              </button>
              <button type="button" className="tw-tool-btn" onClick={() => copyText(card.answer_en, "例句")} disabled={!card.answer_en} title="复制例句">
                <Icon name="quote" size={14} />
                <span>复制例句</span>
              </button>
              <span className="tw-font-ctrl">
                <button type="button" className="tw-tool-btn" onClick={() => onAdjustRead?.(-0.05)} title="缩小字号">A-</button>
                <button type="button" className="tw-tool-btn" onClick={() => onAdjustRead?.(0.05)} title="放大字号">A+</button>
              </span>
              {editing ? null : (
                <button type="button" className="tw-tool-btn tw-tool-btn--primary" onClick={() => setEditing(true)} title="编辑这张卡片">
                  <Icon name="pencil" size={14} />
                  <span>编辑卡片</span>
                </button>
              )}
            </div>
          </div>

          <div className="tw-hero-keys">
            <div className="tw-type-hint">
              直接打字跟背 · <kbd>{bindingLabel(keymap.next)}</kbd> 下一张 · <kbd>{bindingLabel(keymap.prev)}</kbd> 上一张 · <kbd>←/→</kbd> 翻页 · <kbd>Home/End</kbd> 首尾 · <kbd>{bindingLabel(keymap.clear)}</kbd> 清空 · 请用英文输入法
            </div>
            {imeActive ? (
              <div className="tw-type-hint is-warn">
                检测到中文输入法，请按 Shift 切到英文后再打（系统仅装微软拼音，无法自动切换）
              </div>
            ) : null}
          </div>
        </div>

        {editing ? (
          <CardEditor
            card={card}
            onClose={() => setEditing(false)}
            onSaved={() => { setRecRefresh((n) => n + 1); onReload?.(); }}
          />
        ) : null}

        {cardDetails}
      </div>

      <div className="tw-view-touchnav">
        <button
          type="button"
          className="tw-touch-btn"
          onClick={() => { if (editing) return; autoTokenRef.current += 1; stopSpeaking(); setIndex(Math.max(0, index - 1)); }}
          disabled={editing || index <= 0}
          aria-label="上一张"
        >‹ 上一张</button>
        <button
          type="button"
          className="tw-touch-btn is-primary"
          onClick={() => { if (editing) return; autoTokenRef.current += 1; stopSpeaking(); setIndex(Math.min(cards.length - 1, index + 1)); }}
          disabled={editing || index >= cards.length - 1}
          aria-label="下一张"
        >下一张 ›</button>
      </div>

      {showRelation ? <RelationDrawer cardId={card.id} onClose={() => setShowRelation(false)} /> : null}
    </div>
  );
}

/* ---------------------------- 打字跟背 ---------------------------- */

function TypingText({ tokens, target = "", typedWords = [], wordIndex = 0, fxOn = true }) {
  const items = Array.isArray(tokens) && tokens.length
    ? tokens
    : String(target || "").split(/\s+/).filter(Boolean).map((text) => ({ text, ph: false }));
  let fixedIdx = 0;
  const rendered = items.map((token, ti) => {
    if (token.ph) {
      return (
        <span key={`ph-${ti}`} className="tw-typed-word is-ph">
          <span className="tw-typed-char is-ph">{token.text}</span>
        </span>
      );
    }
    const word = String(token.text || "");
    const wordPos = fixedIdx;
    const typed = typedWords[wordPos] || "";
    const isCurrent = wordPos === wordIndex;
    fixedIdx += 1;
    const nodes = [];
    Array.from(word).forEach((ch, ci) => {
      const delay = { animationDelay: `${wordPos * 24 + ci * 16}ms` };
      if (isCurrent && ci === typed.length) {
        nodes.push(<span key={`c-${ci}`} className="tw-typed-caret" />);
      }
      if (ci < typed.length) {
        const ok = typed[ci].toLowerCase() === ch.toLowerCase();
        nodes.push(<span key={ci} style={delay} className={`tw-typed-char ${ok ? "is-ok" : "is-bad"}`}>{ok ? ch : typed[ci]}</span>);
      } else {
        nodes.push(<span key={ci} style={delay} className="tw-typed-char is-idle">{ch}</span>);
      }
    });
    if (isCurrent && typed.length >= word.length) {
      nodes.push(<span key="c-end" className="tw-typed-caret" />);
    }
    return <span key={`w-${ti}`} className="tw-typed-word">{nodes}</span>;
  });
  return (
    <span className={`tw-typed-track${fxOn ? " is-fx" : ""}`} aria-hidden="true">
      {rendered}
    </span>
  );
}

/* ------------------------------ 小测 ------------------------------ */

function QuizPane({ queue, index, setIndex, loading, onReload, onAnswered, spellCheckEnabled = false, onRestartBatch, onOpenWrong, onContinue, continueLabel = "继续", doneTitle = "本轮小测完成", doneSub = "其余未一次答对的卡片已保留在错题本，并累计错误次数。", reloadLabel = "刷新队列" }) {
  const card = queue[index] || null;
  const [answer, setAnswer] = useState("");
  const [inputCaret, setInputCaret] = useState(0);
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState("");
  const [hint, setHint] = useState(0);
  const [busy, setBusy] = useState(false);
  const [multiAnswers, setMultiAnswers] = useState([]);
  const [errorCount, setErrorCount] = useState(0);
  const [imeHint, setImeHint] = useState(false);
  // 已露出的字母数（单调递增，保证每次提示至少多露一个字母）
  const [revealed, setRevealed] = useState(0);
  // 每次切题自增，确保回到同一张卡时也能重置本地作答状态
  const [navKey, setNavKey] = useState(0);
  // 已掌握（首次无提示拼对）的卡片集合
  const [cleared, setCleared] = useState(() => new Set());
  const clearedRef = useRef(new Set());
  // 每张卡的最佳成绩：{ mastered, bestScore, attempts }，用于结算页准确率
  const [cardOutcomes, setCardOutcomes] = useState({});
  const startedAtRef = useRef(Date.now());
  const inputRef = useRef(null);
  const multiRefs = useRef([]);
  const scrollRef = useRef(null);
  const resultRef = useRef(null);
  const nextRef = useRef(null);
  const lastAnswerRef = useRef(""); // 最近一次提交的用户答案，用于按「已拼对前缀」给提示
  // 连击：连续判为正确（正确/接近都算对）+1，判错清零；并记录本轮最高连击
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const streakRef = useRef(0);
  const maxStreakRef = useRef(0);
  // 整批用时：startedAtRef 会随切题重置（用于单题计时），这里单独记本批开始时间
  const sessionStartRef = useRef(Date.now());
  // 供全局 keydown 调用最新的「显示答案」，避免闭包过期
  const revealAnswerRef = useRef(null);
  // 提交真正失败（网络/ok:false）时置真，用于 pane 内展示「重试提交」
  const [submitError, setSubmitError] = useState(false);

  const target = card ? targetOf(card) : "";
  // 词组/单词统一：只要有例句，就在例句里挖空作答（词组整条挖空，天然一致、
  // 可含空格）；只有例句就是词条本身（挖空后前后都没字）时才退回「按中文默写」。
  const isPhraseCard = Boolean(card) && (
    card.isPhrase === true
    || card.card_kind === "phrase"
    || card.primary_category === "phrase"
    // 兜底：小测卡片可能没有分类字段，但词组的目标（target）一定含空格，单词不会
    || /\s/.test(String(target || "").trim())
  );
  const rawBlank = card
    ? inlineBlank(card.answer_en, card.example_match?.anchors || [], target)
    : { before: "", answer: "", after: "", blanked: false };
  const blank = (rawBlank.blanked
    && !String(rawBlank.before || "").trim()
    && !String(rawBlank.after || "").trim())
    ? { before: "", answer: "", after: "", blanked: false }
    : rawBlank;
  const multiBlanks = card && Array.isArray(card.blanks) && card.blanks.length > 1 ? card.blanks : null;
  const multiExpected = multiBlanks && card.answer_en
    ? multiBlanks.map((b) => String(card.answer_en).slice(b.start, b.end)).join(" ")
    : "";
  const hintSteps = [
    "已显示字数（每格一个字母）",
    "已标出你拼对的部分，并给出下一个字母",
  ];
  // 本卡要读的「单词」：挖空词优先，否则目标表达，最后整句
  const expectedAnswer = multiBlanks ? multiExpected : (blank.blanked ? blank.answer : target);
  const speakWord = () => { if (card) speakText(expectedAnswer || card.answer_en); };
  // 一级提示就是「字数格」，所以从 hint 1 起就进入逐格填写，避免提示了却看不出字数
  const isSlotMode = hint >= 1;
  // 自定义光标始终跟随真实输入框选区，不再固定指向第一个空位或末尾。
  const caretIndex = Math.max(0, Math.min(answer.length, inputCaret));
  const caretRef = useRef(0);
  caretRef.current = caretIndex;

  const recordOutcome = (cardId, patch = {}) => {
    setCardOutcomes((prev) => {
      const existing = prev[cardId] || { mastered: false, bestScore: 0, attempts: 0, wrongAttempts: 0, rating: 0 };
      // mastered 只表示「本轮第一次就无提示拼对」，一旦错过，后续答对也不改回 true。
      const mastered = existing.mastered || Boolean(patch.mastered);
      return {
        ...prev,
        [cardId]: {
          mastered,
          bestScore: mastered ? 1 : 0,
          attempts: existing.attempts + 1,
          wrongAttempts: existing.wrongAttempts + (Number(patch.wrongAttempts) || 0),
          // 每张卡的 rating 取最近一次判分结果，供结算页统计评级分布
          rating: Number(patch.rating) || existing.rating || 0,
        },
      };
    });
  };

  // 记录连击：hit=true 正确/接近则 +1，否则清零；同步刷新最高连击
  const applyStreak = (hit) => {
    const next = hit ? streakRef.current + 1 : 0;
    streakRef.current = next;
    setStreak(next);
    if (next > maxStreakRef.current) {
      maxStreakRef.current = next;
      setMaxStreak(next);
    }
  };

  // 离开练习（卸载）时停止仍可能播放的读音
  useEffect(() => () => stopSpeaking(), []);
  // 每批（queue 变化）开始计时，用于结算页展示整批用时
  useEffect(() => { sessionStartRef.current = Date.now(); }, [queue]);
  useEffect(() => {
    setAnswer("");
    setInputCaret(0);
    setMultiAnswers(multiBlanks ? multiBlanks.map(() => "") : []);
    setResult(null);
    setMessage("");
    setSubmitError(false);
    setHint(0);
    setErrorCount(0);
    setRevealed(0);
    lastAnswerRef.current = "";
    setImeHint(false);
    // 切题时打断上一题还在播的读音
    stopSpeaking();
    startedAtRef.current = Date.now();
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    // 切换题目后自动聚焦作答框：首帧 DOM 可能还没就绪，补一次延迟聚焦
    if (card) {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      const timer = window.setTimeout(() => {
        const box = multiBlanks ? multiRefs.current[0] : inputRef.current;
        box?.focus?.({ preventScroll: true });
      }, 60);
      return () => window.clearTimeout(timer);
    }
    return undefined;
    // navKey：每次切题（含回到同一张卡）自增，保证本地作答状态被重置
  }, [card?.id, card?.__quizSessionId, navKey]);

  // 小测·填空：每进入一道挖空例句题，自动朗读整句，帮助在语境里作答（尊重全局音效开关）
  useEffect(() => {
    if (!card || !blank.blanked || !card.answer_en) return undefined;
    let muted = false;
    try { muted = window.localStorage.getItem("openexam:view:sound") === "0"; } catch { muted = false; }
    if (muted) return undefined;
    const timer = window.setTimeout(() => { speakText(card.answer_en); }, 350);
    return () => window.clearTimeout(timer);
  }, [card?.id, card?.__quizSessionId, navKey, blank.blanked, card?.answer_en]);

  useEffect(() => {
    if (!result) return;
    resultRef.current?.scrollIntoView({ block: "nearest", behavior: "auto" });
    // 判分后输入框被禁用，焦点会丢到 body，Enter 就没反应了；把焦点交给「下一题」
    nextRef.current?.focus({ preventScroll: true });
  }, [result]);

  // 程序补字/退格后，把原生输入框选区同步到自定义光标；方向键则由 onSelect 反向同步。
  useEffect(() => {
    const box = inputRef.current;
    if (!box || multiBlanks || !blank.blanked || result || document.activeElement !== box) return;
    const at = Math.max(0, Math.min(answer.length, inputCaret));
    if (box.selectionStart !== at || box.selectionEnd !== at) box.setSelectionRange(at, at);
  }, [answer, inputCaret, multiBlanks, blank.blanked, result]);

  const submit = async () => {
    if (!card || busy) return;
    const usingMulti = Boolean(multiBlanks);
    if (usingMulti) {
      if (multiAnswers.some((value) => !String(value || "").trim())) {
        setMessage("还有空格没填完，补齐后再提交");
        return;
      }
    } else if (!answer.trim()) {
      setMessage("请先写出英文表达");
      return;
    }
    // 允许写到一半就提交（槽位里仍有下划线），这样才能按「已拼对前缀」逐步给提示
    const rawAnswer = usingMulti ? multiAnswers.map((value) => String(value || "").trim()).join(" ") : answer;
    const finalAnswer = usingMulti ? rawAnswer : rawAnswer.replace(/_/g, "");
    lastAnswerRef.current = finalAnswer;
    setBusy(true);
    setMessage("");
    setSubmitError(false);
    try {
      const durationMs = Date.now() - startedAtRef.current;
      const sessionId = card.__quizSessionId;
      let response;
      if (sessionId && api().quiz?.submit) {
        const raw = await api().quiz.submit({
          sessionId,
          index: card.__quizIndex,
          userAnswer: finalAnswer,
          hintLevel: hint,
          durationMs,
        });
        const data = raw?.data ?? raw;
        if (data && data.ok === false) {
          setMessage(data.message || "提交失败");
          setSubmitError(true);
          return;
        }
        response = data?.result ?? data;
      } else {
        response = await api().submitReview({
          cardId: card.id,
          userAnswer: finalAnswer,
          expectedAnswer: usingMulti ? multiExpected : (blank.blanked ? blank.answer : targetOf(card)),
          questionType: "quiz",
          singleStage: true,
          firstTry: errorCount === 0 && hint === 0 && !cardOutcomes[card.id]?.attempts,
          durationMs,
          hintLevel: hint,
          hintCount: hint,
          // 同一张卡在同一轮里重复拼错，只记 1 次错词本错误次数
          countWrong: errorCount === 0,
        });
      }
      const verdict = (response?.grade || {}).verdict || response?.verdict || "";
      // 连击：正确 / 接近都算对，判错（含 partial 之外的错误）清零
      applyStreak(verdict === "correct" || verdict === "partial");
      const clean = errorCount === 0 && hint === 0;
      const firstTryCorrect = clean && !cardOutcomes[card.id]?.attempts;
      if (verdict === "correct") {
        speakWord();
        onAnswered?.(response);
        if (clean) {
          // 无提示拼对就结束本题；但本轮曾经答错/用提示时，不计入首次正确率。
          clearedRef.current.add(card.id);
          setCleared(new Set(clearedRef.current));
          playLevelUp();
        } else {
          // 借助提示拼对：不删题，之后还要再独立拼对一次。
          playError();
        }
        recordOutcome(card.id, { mastered: firstTryCorrect, rating: Number(response?.rating) || 0 });
        setResult(response);
        return;
      }
      // 答错：不显示答案，按阶梯给提示
      const nextError = errorCount + 1;
      setErrorCount(nextError);
      playError();
      recordOutcome(card.id, { wrongAttempts: 1 });
      // 不再显示字数/逐格提示：答错只提示再试，输入保持普通可编辑
      setMessage(nextError === 1 ? "答案不对，再试一次。" : `已尝试 ${nextError} 次，再想想。`);
    } catch (error) {
      setMessage(error?.message || "提交失败");
      setSubmitError(true);
    } finally {
      setBusy(false);
    }
  };

  const advanceHint = () => {
    if (result || busy || multiBlanks || !expectedAnswer) return;
    if (hint === 0) {
      // 第一次点提示：显示字数（纯下划线）
      setHint(1);
      if (blank.blanked) {
        setAnswer(underscoreSlots(expectedAnswer));
        setInputCaret(0);
      }
      setMessage("已显示字数，再试一次。");
    } else {
      // 再点：标出已拼对的前缀，并多给出一个字母
      const prefix = correctPrefixLength(answer, expectedAnswer);
      const nextRevealed = Math.max(revealed, prefix + 1);
      setRevealed(nextRevealed);
      setHint(2);
      if (blank.blanked) {
        const nextAnswer = revealHint(answer, expectedAnswer, nextRevealed);
        setAnswer(nextAnswer);
        const empty = nextAnswer.indexOf("_");
        setInputCaret(empty === -1 ? nextAnswer.length : empty);
      }
      setMessage("已标出你拼对的部分，并给出下一个字母。");
    }
    // 点提示按钮会把焦点留在按钮上；聚焦后恢复最新光标位置。
    setTimeout(() => {
      const box = inputRef.current;
      if (!box) return;
      const at = Math.min(caretRef.current, box.value.length);
      box.focus({ preventScroll: true });
      box.setSelectionRange(at, at);
      setInputCaret(at);
    }, 0);
  };

  // 直接显示答案：按「答错」入库（写 FSRS + 错词本），不是跳过
  const revealAnswer = async () => {
    if (!card || busy || result) return;
    const usingMulti = Boolean(multiBlanks);
    const expected = usingMulti ? multiExpected : (blank.blanked ? blank.answer : targetOf(card));
    setBusy(true);
    setMessage("");
    try {
      const durationMs = Date.now() - startedAtRef.current;
      const sessionId = card.__quizSessionId;
      let response;
      // 用空作答提交，判分必然为错误，从而记入错词本
      if (sessionId && api().quiz?.submit) {
        const raw = await api().quiz.submit({
          sessionId,
          index: card.__quizIndex,
          userAnswer: "",
          hintLevel: 3,
          durationMs,
        });
        const data = raw?.data ?? raw;
        if (data && data.ok === false) {
          setMessage(data.message || "提交失败");
          return;
        }
        response = data?.result ?? data;
      } else {
        response = await api().submitReview({
          cardId: card.id,
          userAnswer: "",
          expectedAnswer: expected,
          questionType: "quiz",
          singleStage: true,
          firstTry: false,
          durationMs,
          hintLevel: 3,
          hintCount: 1,
          countWrong: errorCount === 0,
        });
      }
      playError();
      // 显示答案按「判错」处理，连击清零
      applyStreak(false);
      setErrorCount(3);
      setHint(2);
      if (!usingMulti && expected) {
        setRevealed(Array.from(String(expected)).filter((c) => c !== " ").length);
      }
      setResult(response || { grade: { verdict: "wrong", score: 0 }, rating: 1 });
      recordOutcome(card.id, { wrongAttempts: 1, rating: Number((response && response.rating) || 1) });
      onAnswered?.(response);
      // 显示答案时朗读单词
      speakWord();
    } catch (error) {
      setMessage(error?.message || "提交失败");
    } finally {
      setBusy(false);
    }
  };
  // 让全局快捷键始终调用最新的「显示答案」
  revealAnswerRef.current = revealAnswer;

  // 无论焦点在哪，敲字母都能直接作答；输入位置跟随当前光标。
  const applyChar = useCallback((char) => {
    if (!card || result || multiBlanks || char === " ") return;
    playKey();
    if (isSlotMode) {
      setAnswer((prev) => {
        const chars = Array.from(prev);
        let at = Math.max(0, Math.min(chars.length, caretIndex));
        while (at < chars.length && chars[at] === " ") at += 1;
        if (at >= chars.length) return prev;
        chars[at] = char;
        let nextCaret = at + 1;
        while (nextCaret < chars.length && chars[nextCaret] === " ") nextCaret += 1;
        setInputCaret(nextCaret);
        return chars.join("");
      });
      return;
    }
    const limit = 160;
    setAnswer((prev) => {
      const at = Math.max(0, Math.min(prev.length, caretIndex));
      const next = (prev.slice(0, at) + char + prev.slice(at)).slice(0, limit);
      setInputCaret(Math.min(at + 1, next.length));
      return next;
    });
  }, [card, result, multiBlanks, isSlotMode, blank.answer, blank.blanked, caretIndex]);

  const eraseChar = useCallback(() => {
    if (!card || result || multiBlanks) return;
    setAnswer((prev) => {
      const chars = Array.from(prev);
      let at = Math.max(0, Math.min(chars.length, caretIndex)) - 1;
      if (isSlotMode) while (at >= 0 && chars[at] === " ") at -= 1;
      if (at < 0) return prev;
      if (isSlotMode) chars[at] = "_";
      else chars.splice(at, 1);
      setInputCaret(at);
      return chars.join("");
    });
  }, [card, result, multiBlanks, isSlotMode, caretIndex]);

  useEffect(() => {
    if (!card) return undefined;
    const onKeyDown = (event) => {
      // Ctrl / Cmd + Enter：显示答案（等价于「显示答案」按钮）；已判分或已显示则忽略
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        if (result || busy) return;
        event.preventDefault();
        revealAnswerRef.current?.();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const element = event.target;
      const tag = (element?.tagName || "").toLowerCase();
      // 出结果后 Enter 统一由这里处理：打断正在播的读音，再进下一题
      if (result) {
        if (event.key === "Enter") {
          event.preventDefault();
          stopSpeaking();
          goNext();
        }
        return;
      }
      if (["input", "textarea", "select"].includes(tag) || element?.isContentEditable) return;
      if (event.isComposing || event.key === "Process") {
        setImeHint(true);
        return;
      }
      if (blank.blanked && !multiBlanks && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        setInputCaret((prev) => {
          if (event.key === "Home") return 0;
          if (event.key === "End") return answer.length;
          return Math.max(0, Math.min(answer.length, prev + (event.key === "ArrowLeft" ? -1 : 1)));
        });
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        submit();
        return;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        eraseChar();
        return;
      }
      if (event.key.length === 1 && !/[\u4e00-\u9fa5]/.test(event.key)) {
        event.preventDefault();
        setImeHint(false);
        applyChar(event.key);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [card?.id, result, busy, hint, answer, multiAnswers, eraseChar, applyChar]);

  const goPrev = () => {
    stopSpeaking();
    setNavKey((k) => k + 1);
    setIndex(Math.max(0, index - 1));
  };

  const goNext = () => {
    stopSpeaking();
    const clearedSet = clearedRef.current;
    let next = index + 1;
    for (let step = 0; step < queue.length; step += 1) {
      if (next >= queue.length) next = 0;
      if (!clearedSet.has(queue[next]?.id)) {
        // navKey 自增：即使下一张是之前答过（未掌握）的同一张卡，也重置本地作答状态
        setNavKey((k) => k + 1);
        setIndex(next);
        return;
      }
      next += 1;
    }
    if (card?.__quizSessionId && api()?.quiz?.finish) {
      api().quiz.finish({ sessionId: card.__quizSessionId });
    }
    setNavKey((k) => k + 1);
    setIndex(queue.length);
  };

  if (!card) {
    const finished = index >= queue.length && queue.length > 0;
    if (finished) {
      const total = queue.length;
      const firstTry = queue.filter((c) => cardOutcomes[c.id]?.mastered).length;
      const rate = total ? Math.round((firstTry / total) * 100) : 0;
      const wrongCards = queue.filter((c) => cardOutcomes[c.id] && !cardOutcomes[c.id].mastered).length;
      const durationMs = Date.now() - sessionStartRef.current;
      const minutes = Math.floor(durationMs / 60000);
      const seconds = Math.round((durationMs % 60000) / 1000);
      const durationText = minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
      const ratingDist = [1, 2, 3, 4].map((r) => ({ r, n: queue.filter((c) => Number(cardOutcomes[c.id]?.rating) === r).length }));
      return (
        <div className="tw-pane tw-pane-quiz-done">
          <div className="tw-quiz-done-card">
            <h2>{doneTitle}</h2>
            <p className="tw-quiz-done-sub">{doneSub}</p>
            <div className="tw-quiz-done-stats">
              <div><strong>{total}</strong><span>题量</span></div>
              <div><strong>{firstTry}/{total}</strong><span>首次答对 {rate}%</span></div>
              <div><strong>{wrongCards}</strong><span>需再练</span></div>
              <div><strong>{durationText}</strong><span>用时</span></div>
              <div><strong>{maxStreak}</strong><span>最高连击</span></div>
            </div>
            {ratingDist.some((d) => d.n > 0) ? (
              <div className="tw-quiz-done-ratings">
                <span className="tw-muted">评级分布：</span>
                {ratingDist.filter((d) => d.n > 0).map((d) => (
                  <span key={d.r} className={`tw-rating rating-${d.r}`}>{RATING_LABELS[d.r] || d.r} × {d.n}</span>
                ))}
              </div>
            ) : null}
            <div className="tw-quiz-done-actions">
              {onContinue ? <button type="button" className="tw-btn tw-btn-primary" onClick={() => onContinue()}>{continueLabel}</button> : null}
              {!onContinue && onRestartBatch ? <button type="button" className="tw-btn tw-btn-primary" onClick={() => onRestartBatch()}>再来一批</button> : null}
              {onOpenWrong ? <button type="button" className="tw-btn" onClick={() => onOpenWrong()}>去错词本</button> : null}
              <button type="button" className={`tw-btn ${(onContinue || onRestartBatch) ? "tw-btn-ghost" : "tw-btn-primary"}`} onClick={onReload} disabled={loading}>{loading ? "刷新中…" : reloadLabel}</button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="tw-pane tw-pane-empty">
        <strong>{loading ? "正在载入队列…" : "今日队列已清空"}</strong>
        <span>新卡会按导入顺序加入；到期卡会在设定时间后自动出现。</span>
        <button type="button" className="tw-btn" onClick={onReload} disabled={loading}>
          {loading ? "刷新中…" : "刷新队列"}
        </button>
      </div>
    );
  }

  const anchors = card.example_match?.anchors || [];
  const blanked = anchors.length ? blankByAnchors(card.answer_en, anchors) : blankSentence(card.answer_en, target);
  // 例句不覆盖考点时没有挖空锚点，退化成「字数 → 字母提示」两级，
  // 口径与挖空模式一致：默认什么都不给，错一次露字数，再错标出拼对前缀并多给一个字母。
  const fallbackTokens = target && hint >= 1
    ? Array.from(hint >= 2 ? revealHint(answer, target, revealed) : underscoreSlots(target))
    : [];
  // 词卡（答案就是一两个词）和句子卡的作答方式不同：前者看中文默写，后者只填挖空部分
  const answerWordCount = String(card.answer_en || "").trim().split(/\s+/).filter(Boolean).length;
  const isSentenceCard = answerWordCount >= 4;
  // 题干大字只放释义；例句正下方那行放题面英文的译文（prompt_zh），两者不互相顶替
  const definitionText = condenseHint(card.hint_zh || card.prompt_zh, { maxLen: 24, perPos: 2, maxPos: 2 }) || "—";
  const exampleZh = stripVariantNote(card.prompt_zh);
  // prompt_zh 偶有「就是释义」的卡（`n. 蝙蝠, 球棒 / v. …`），那种不重复显示
  const showExampleZh = Boolean(exampleZh)
    && exampleZh !== stripVariantNote(card.hint_zh)
    && exampleZh !== stripVariantNote(definitionText);
  // 整句默写时中文是「题目」而不是「注解」，要放到输入框上方，不能压到句子底下
  const isDictation = !multiBlanks && Boolean(card.answer_en) && !blank.blanked;
  // 本轮只有第一次就无提示拼对才计正确率；其余答对均保留错题记录。
  const nonFirstCorrect = Boolean(result)
    && (((result?.grade || {}).verdict || result?.verdict) === "correct")
    && !cardOutcomes[card.id]?.mastered;
  const currentWrongAttempts = cardOutcomes[card.id]?.wrongAttempts || 0;

  return (
    <div className="tw-pane tw-pane-quiz">
      <TopNav
        prevLabel="上一张"
        nextLabel="下一张"
        onPrev={goPrev}
        onNext={goNext}
        prevDisabled={index <= 0}
        nextDisabled={false}
        center={`已完成 ${cleared.size} / 剩 ${Math.max(0, queue.length - cleared.size)}`}
      />

      <div className="tw-quiz-progressbar">
        <div className="tw-progress-track">
          <div className="tw-progress-fill" style={{ width: `${queue.length ? Math.round((cleared.size / queue.length) * 100) : 0}%` }} />
        </div>
        <span className="tw-quiz-progress-text">{cleared.size} / {queue.length}</span>
        {streak > 0 ? (
          <span className="tw-quiz-streak">连击 {streak}{maxStreak > streak ? ` · 最高 ${maxStreak}` : ""}</span>
        ) : (maxStreak > 0 ? (
          <span className="tw-quiz-streak is-dim">最高连击 {maxStreak}</span>
        ) : null)}
      </div>

      <div className="tw-scroll" ref={scrollRef}>
        <div className="tw-quiz-head">
          <div className="tw-quiz-head-top">
            <div className="tw-quiz-chips">
              {card.queueKind === "new" ? <span className="tw-chip is-new">新卡</span> : <span className="tw-chip">到期复习</span>}
              {card.tag ? <span className="tw-chip">{card.tag}</span> : null}
              {card.primary_category ? <CategoryBadge category={card.primary_category} /> : null}
            </div>
          </div>
          <div className="tw-quiz-def">
            {/* 题干是整页最大的字，只留两个词性、每段两个义项，否则长释义会压垮版式 */}
            <span className="tw-quiz-def-text">{definitionText}</span>
            {card.pron ? <span className="tw-quiz-pron">{card.pron}</span> : null}
          </div>
        </div>

        {card.answer_en ? (
          <section
            className="tw-section tw-quiz-sentence-section"
            onClick={(event) => {
              if (result) return;
              const tag = (event.target?.tagName || "").toLowerCase();
              if (tag === "input" || tag === "textarea" || tag === "button") return;
              const box = multiBlanks ? multiRefs.current[0] : inputRef.current;
              box?.focus?.({ preventScroll: true });
            }}
          >
            <div className="tw-sentence">
              <p className={`tw-sentence-en tw-inline-sentence${result ? "" : " is-blind"}`}>
                {multiBlanks ? (
                  (() => {
                    const src = String(card.answer_en || "");
                    const nodes = [];
                    let cursor = 0;
                    multiBlanks.forEach((b, bi) => {
                      if (b.start > cursor) nodes.push(<span key={`mt${bi}`}>{src.slice(cursor, b.start)}</span>);
                      nodes.push(
                        <input
                          key={`mb${bi}`}
                          ref={(el) => { multiRefs.current[bi] = el; }}
                          className="tw-multi-blank"
                          value={multiAnswers[bi] || ""}
                          onChange={(event) => {
                            playKey();
                            const value = event.target.value.replace(/\s+/g, " ");
                            setMultiAnswers((prev) => {
                              const next = Array.isArray(prev) ? prev.slice() : [];
                              next[bi] = value;
                              return next;
                            });
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.shiftKey) {
                              event.preventDefault();
                              if (result) return;
                              submit();
                            }
                          }}
                          disabled={Boolean(result) || busy}
                          spellCheck={false}
                          autoCorrect="off"
                          autoCapitalize="off"
                          style={{ width: `${Math.max(6, b.end - b.start)}ch`, margin: "0 2px" }}
                          aria-label={`例句填空${bi + 1}`}
                        />,
                      );
                      cursor = b.end;
                    });
                    if (cursor < src.length) nodes.push(<span key="mt-tail">{src.slice(cursor)}</span>);
                    return nodes;
                  })()
                ) : blank.blanked ? (
                  <>
                    {blank.before}
                    <span className={`tw-masked-wrap${result && ((result?.grade || {}).verdict === "wrong" || result?.verdict === "wrong") ? " is-wrong" : ""}`}>
                      {hint === 0 ? (
                        <span className="tw-mask-continuous">
                          {answer.slice(0, caretIndex)}
                          {!result && !busy ? <span className="tw-mask-caret" /> : null}
                          {answer.slice(caretIndex)}
                        </span>
                      ) : (
                        <span className="tw-masked-line" aria-hidden="true">
                        {groupMaskTokens(blank.answer).map((group) => (
                          <span key={`mask-${group.tokens[0].index}`} className={`tw-mask-word${group.type === "space" ? " is-space" : ""}`}>
                            {group.tokens.map(({ char, index: charIndex }) => {
                              const showCaret = charIndex === caretIndex && !result && !busy;
                              const isSpace = char === " ";
                              const filled = Boolean(answer[charIndex]) && answer[charIndex] !== "_";
                              return (
                                <span key={`${charIndex}-${char}`} className={`tw-mask-slot${showCaret ? " is-current" : ""}`}>
                                  {showCaret ? <span className="tw-mask-caret" /> : null}
                                  {isSpace ? <span className="tw-mask-space" /> : (
                                    <span className={`tw-mask-char ${filled ? "is-filled" : "is-empty"}`}>
                                      {filled ? answer[charIndex] : "_"}
                                    </span>
                                  )}
                                </span>
                              );
                            })}
                          </span>
                        ))}
                        {caretIndex >= blank.answer.length && !result && !busy ? (
                          <span className="tw-mask-caret" />
                        ) : null}
                      </span>
                      )}
                      <input
                        ref={inputRef}
                        className="tw-masked-capture"
                        value={answer}
                        onChange={(event) => {
                          if (isSlotMode) return;
                          // 单条横线（连续输入）不锁字数：词组/长词都能写全，空格照常
                          const nextValue = event.target.value
                            .replace(/[\u4e00-\u9fa5]/g, "")
                            .replace(/\s+/g, " ");
                          // 连续输入模式此前没有按键音，这里按新增字符补上
                          if (nextValue.length > answer.length) playKey();
                          if (/[\u4e00-\u9fa5]/.test(event.target.value)) setImeHint(true);
                          setAnswer(nextValue);
                          setInputCaret(event.target.selectionStart ?? nextValue.length);
                        }}
                        onSelect={(event) => {
                          setInputCaret(event.target.selectionStart ?? 0);
                        }}
                        onKeyUp={(event) => {
                          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
                            setInputCaret(event.currentTarget.selectionStart ?? 0);
                          }
                        }}
                        onClick={(event) => {
                          setInputCaret(event.currentTarget.selectionStart ?? 0);
                        }}
                        onFocus={(event) => {
                          setInputCaret(event.currentTarget.selectionStart ?? 0);
                        }}
                        onPaste={(event) => {
                          if (!isSlotMode) return;
                          event.preventDefault();
                          const text = event.clipboardData?.getData("text") || "";
                          setAnswer((prev) => {
                            const chars = Array.from(prev);
                            let at = caretIndex;
                            for (const char of Array.from(text)) {
                              if (char === "_" || char === " ") continue;
                              while (at < chars.length && chars[at] === " ") at += 1;
                              if (at >= chars.length) break;
                              chars[at] = char;
                              at += 1;
                            }
                            setInputCaret(at);
                            return chars.join("");
                          });
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            if (result) return;
                            submit();
                            return;
                          }
                          // 左右键/Home/End 保持原生行为，由 onSelect 同步自定义光标。
                          if (!isSlotMode || result || busy) return;
                          if (event.key === " ") {
                            event.preventDefault();
                            return;
                          }
                          if (event.key === "Backspace") {
                            event.preventDefault();
                            eraseChar();
                            return;
                          }
                          if (event.ctrlKey || event.metaKey || event.altKey) return;
                          if (event.key.length === 1 && !/[\u4e00-\u9fa5]/.test(event.key)
                            && (/[A-Za-z'’\-.,;:?!()]/.test(event.key) || blank.answer.includes(event.key))) {
                            event.preventDefault();
                            applyChar(event.key);
                          }
                        }}
                        inputMode="latin"
                        lang="en"
                        spellCheck={false}
                        autoCorrect="off"
                        autoCapitalize="off"
                        disabled={Boolean(result) || busy}
                        aria-label="例句填空"
                      />
                    </span>
                    {blank.after}
                  </>
                ) : (
                  <span className="tw-quiz-fallback">
                    <span className="tw-quiz-fallback-label">
                      {isPhraseCard ? "按中文提示默写词组/表达（可含空格）" : isSentenceCard ? "例句未覆盖考点，按中文提示默写整句" : "按中文提示写出英文"}
                    </span>
                    {showExampleZh ? <span className="tw-quiz-fallback-zh">{exampleZh}</span> : null}
                    {hint >= 1 && fallbackTokens.length ? (
                      <span className="tw-masked-line tw-quiz-fallback-slots" aria-hidden="true">
                        {groupMaskTokens(fallbackTokens.join("")).map((group) => (
                          <span key={`fg${group.tokens[0].index}`} className={`tw-mask-word${group.type === "space" ? " is-space" : ""}`}>
                            {group.tokens.map(({ char: ch, index: tokenIndex }) => (ch === " " ? (
                              <span key={`fs${tokenIndex}`} className="tw-mask-space" />
                            ) : (
                              <span key={`fs${tokenIndex}`} className="tw-mask-slot">
                                <span className={`tw-mask-char ${ch === "_" ? "is-empty" : "is-filled"}`}>
                                  {ch === "_" ? "_" : ch}
                                </span>
                              </span>
                            )))}
                          </span>
                        ))}
                      </span>
                    ) : null}
                    <input
                      ref={inputRef}
                      className="tw-quiz-fallback-input"
                      value={answer}
                      onChange={(event) => { playKey(); setAnswer(event.target.value.slice(0, 160)); }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          if (result) return;
                          submit();
                        }
                      }}
                      placeholder="在此输入英文（词组可带空格）"
                      inputMode="latin"
                      lang="en"
                      spellCheck={Boolean(spellCheckEnabled)}
                      autoCorrect="off"
                      autoCapitalize="off"
                      disabled={Boolean(result) || busy}
                      aria-label="默写词组"
                    />
                  </span>
                )}
                <button
                  type="button"
                  className="tw-sound tw-quiz-sound"
                  onClick={() => speakText(card.answer_en)}
                  title="播放例句音频"
                  aria-label="播放例句音频"
                >
                  <Icon name="volume" size={14} />
                </button>
              </p>
              {showExampleZh && !isDictation ? <p className="tw-sentence-zh tw-quiz-sentence-zh">{exampleZh}</p> : null}
            </div>
          </section>
        ) : null}

        <div className="tw-quiz-answer">

          {!result ? (
            <div className="tw-quiz-actions">
              <button type="button" className="tw-btn tw-btn-primary" onClick={submit} disabled={busy}>
                {busy ? "判分中…" : "提交答案"}
              </button>
              <button type="button" className="tw-btn tw-quiz-reveal" onClick={revealAnswer} disabled={busy}>
                显示答案
              </button>
              <span className="tw-quiz-enter-hint">直接打字即可作答 · Enter 提交</span>
            </div>
          ) : null}
          {imeHint && !result ? (
            <div className="tw-quiz-ime-hint">检测到中文输入法，请按 Shift 切到英文后再作答</div>
          ) : null}
          {message ? (
            <div className="tw-error tw-error-inline">
              <span>{message}</span>
              {submitError ? (
                <button type="button" className="tw-btn tw-btn-sm" onClick={submit} disabled={busy}>
                  {busy ? "重试中…" : "重试提交"}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {result ? (
          <div className={`tw-result ${((result.grade || {}).verdict || result.verdict) === "correct" ? "is-ok" : "is-bad"}`} ref={resultRef}>
            <div className="tw-result-head">
              <ResultBadge grade={result.grade} />
              <span className={`tw-rating rating-${result.rating}`}>{RATING_LABELS[result.rating] || "—"}</span>
              {nonFirstCorrect ? <span className="tw-muted">（非首次答对，不计正确率 · 错 {currentWrongAttempts} 次）</span> : null}
              <span className="tw-spacer" />
              <span className="tw-muted">下次复习：{formatDue(result.nextDueAt)}</span>
            </div>
            <div className="tw-result-ref">参考答案：<b>{(multiBlanks ? multiExpected : blank.answer) || target}</b></div>
            {result.grade?.words?.length ? (
              <div className="tw-word-grades">
                {result.grade.words.map((word, index) => (
                  <span key={`${word.expected}-${index}`} className={`tw-word-grade is-${word.status}`}>
                    <b>{word.expected || "—"}</b>
                    {word.status !== "correct" && word.actual ? <em>你填：{word.actual}</em> : null}
                  </span>
                ))}
                <span className="tw-word-accuracy">
                  准确率 {Math.round((Number(result.grade.score) || 0) * 1000) / 10}%
                </span>
              </div>
            ) : null}
            {card.answer_en ? <div className="tw-result-example">{highlightFocus(card.answer_en, (multiBlanks ? multiExpected : blank.answer) || target)}</div> : null}
            {result.grade?.verdict === "correct" ? null : <DiffLine grade={result.grade} />}
            {result.grade?.verdict === "correct" ? null : (
              <MistakeCoach
                focus={card.focus_en}
                expected={(multiBlanks ? multiExpected : blank.answer) || target}
                userAnswer={answer}
                missing={result.grade?.missingBlocks || result.grade?.missing || []}
                extra={result.grade?.extra || []}
                sentence={card.answer_en || ""}
                example={card.answer_en || ""}
              />
            )}
            <div className="tw-quiz-actions">
              <button ref={nextRef} type="button" className="tw-btn tw-btn-primary" onClick={goNext}>下一题（Enter）</button>
              <button type="button" className="tw-btn tw-btn-ghost" onClick={() => speakText(card.answer_en || target)}>朗读例句</button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------------------- 卡片详情附加项 ---------------------------- */

function NoteEditor({ cardId, focusKey = "" }) {
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [shared, setShared] = useState(false);

  useEffect(() => {
    let alive = true;
    api()?.note?.get?.({ cardId, focusKey }).then((response) => {
      if (!alive) return;
      if (response?.ok) {
        setNote(response.note || "");
        setSaved(response.note || "");
        setShared(Boolean(response.shared));
      }
    }).catch(() => { /* 忽略 */ });
    return () => { alive = false; };
  }, [cardId, focusKey]);

  const save = async () => {
    setBusy(true);
    setMessage("");
    try {
      const response = await api().note.set({ cardId, focusKey, note });
      if (response?.ok) { setSaved(note); setShared(false); setMessage("已保存（同词跨词库同步）"); }
      else setMessage("保存失败");
    } catch (err) { setMessage(err?.message || "保存失败"); }
    finally { setBusy(false); }
  };

  return (
    <div className="tw-note">
      <div className="tw-section-title">
        我的笔记（不影响默写与判分）
        {shared ? <span className="tw-note-shared">· 来自同词其他词库</span> : null}
      </div>
      <textarea className="tw-textarea" rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="记下易错点、同义表达或使用场景" />
      <div className="tw-actions">
        <button type="button" className="tw-btn" onClick={save} disabled={busy || note === saved}>{busy ? "保存中…" : "保存笔记"}</button>
        {message ? <span className="tw-muted">{message}</span> : null}
      </div>
    </div>
  );
}

function OverrideBar({ cardId }) {
  const [message, setMessage] = useState("");
  const [overrideId, setOverrideId] = useState("");

  const apply = async (rating) => {
    try {
      const response = await api().rating.override({ cardId, newRating: rating, confirm: true });
      if (response?.ok) {
        setOverrideId(response.overrideId || "");
        setMessage(`已改为 ${RATING_LABELS[rating] || rating}（24 小时内可撤回，最多 2 次）`);
      } else {
        setMessage(response?.message || response?.code || "改判失败");
      }
    } catch (err) { setMessage(err?.message || "改判失败"); }
  };

  const undo = async () => {
    try {
      const response = await api().rating.undo({ overrideId, confirm: true });
      if (response?.ok) { setOverrideId(""); setMessage("已撤回，回到自动档"); }
      else setMessage(response?.message || response?.code || "撤回失败");
    } catch (err) { setMessage(err?.message || "撤回失败"); }
  };

  // W12-9 Ctrl+Z 撤销：改判后可用快捷键撤回（不在输入框内时生效）
  useEffect(() => {
    if (!overrideId) return undefined;
    const onKey = (event) => {
      const active = document.activeElement;
      const tag = active?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || active?.isContentEditable) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (event.key === "z" || event.key === "Z")) {
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overrideId]);

  return (
    <div className="tw-override">
      <span className="tw-section-title">手动改判</span>
      {[1, 2, 3, 4].map((rating) => (
        <button key={rating} type="button" className="tw-btn" onClick={() => apply(rating)}>{RATING_LABELS[rating]}</button>
      ))}
      {overrideId ? <button type="button" className="tw-btn" onClick={undo}>撤回改判</button> : null}
      {message ? <span className="tw-muted">{message}</span> : null}
    </div>
  );
}

/* --------------------- 长难句拆解：CETPath 式成分色块 --------------------- */

const SB_KINDS = {
  subj: { label: "主语", cls: "is-subj" },
  verb: { label: "谓语", cls: "is-verb" },
  obj: { label: "宾语/表语", cls: "is-obj" },
  clause: { label: "从句", cls: "is-clause" },
  phrase: { label: "短语", cls: "is-phrase" },
  extra: { label: "插入/同位/并列", cls: "is-extra" },
};
const SB_KIND_ORDER = ["subj", "verb", "obj", "clause", "phrase", "extra"];
const SB_NUM = "①②③④⑤⑥⑦⑧";

function sbMainKind(role) {
  if (role.includes("主语")) return "subj";
  if (role === "谓语") return "verb";
  return "obj";
}

function sbPartKind(role) {
  if (role.includes("从句")) return "clause";
  if (/短语|分词|不定式|动名词|独立主格/.test(role)) return "phrase";
  return "extra";
}

function sbFold(text) {
  return String(text || "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase();
}

/** 片段在原句里的位置：忽略大小写与弯引号，整词匹配 */
function sbLocate(text, piece, from = 0) {
  const needle = sbFold(String(piece || "").replace(/\s+/g, " ").trim());
  if (!needle) return null;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
  const re = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "g");
  re.lastIndex = from;
  const match = re.exec(sbFold(text));
  return match ? [match.index, match.index + match[0].length] : null;
}

/** 把原句切成若干段，每段带主干成分与所属修饰成分 */
function sbRuns(parse) {
  const text = String(parse.en || "");
  const mains = [];
  let pos = 0;
  for (const piece of parse.main || []) {
    const at = sbLocate(text, piece.t, pos);
    if (at) {
      mains.push([at[0], at[1], piece.r]);
      pos = at[1];
    }
  }
  const parts = (parse.parts || []).map((piece) => sbLocate(text, piece.t));
  const cuts = new Set([0, text.length]);
  for (const [a, b] of mains) { cuts.add(a); cuts.add(b); }
  for (const at of parts) if (at) { cuts.add(at[0]); cuts.add(at[1]); }
  const xs = [...cuts].sort((a, b) => a - b);
  const runs = [];
  for (let i = 0; i + 1 < xs.length; i += 1) {
    const a = xs[i];
    const b = xs[i + 1];
    runs.push({
      text: text.slice(a, b),
      main: mains.find(([x, y]) => x <= a && b <= y)?.[2] ?? null,
      inParts: parts.flatMap((at, k) => (at && at[0] <= a && b <= at[1] ? [k] : [])),
      opens: parts.flatMap((at, k) => (at && at[0] === a ? [k] : [])),
    });
  }
  return runs;
}

/** 相邻同成分合并成色块；修饰成分按最里层上色 */
function sbBlocks(parse) {
  const lengths = (parse.parts || []).map((piece) => String(piece.t || "").length);
  const out = [];
  for (const run of sbRuns(parse)) {
    const part = run.inParts.length ? run.inParts.reduce((a, b) => (lengths[b] < lengths[a] ? b : a)) : null;
    const kind = part != null ? sbPartKind(parse.parts[part].r) : run.main ? sbMainKind(run.main) : null;
    const key = part != null ? `p${part}` : run.main ? `m${run.main}` : "";
    const prev = out[out.length - 1];
    if (prev && key && prev.key === key && !run.opens.length) prev.text += run.text;
    else out.push({
      text: run.text,
      kind,
      key,
      part,
      role: part != null ? parse.parts[part].r : (run.main ?? ""),
      opens: [...run.opens].sort((a, b) => lengths[b] - lengths[a]),
    });
  }
  return out;
}

function SentenceBreakdown({ cardId, text = "", zhText = "", autoRun = false, sentenceId = "", zhManual = "", parseZh = "" }) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [on, setOn] = useState(null);
  // 第五步：AI 翻译（可人工修改，保存到 zh_manual）
  const [zhEdit, setZhEdit] = useState("");
  const [zhSaving, setZhSaving] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [zhMsg, setZhMsg] = useState("");

  useEffect(() => {
    if (!sentenceId) return;
    setZhEdit(zhManual || parseZh || "");
    setZhMsg("");
  }, [sentenceId, zhManual, parseZh]);

  const genAiZh = async () => {
    if (!sentenceId || aiBusy) return;
    setAiBusy(true);
    setZhMsg("");
    try {
      const raw = await api()?.paper?.sentenceParse?.({ sentenceId });
      const res = raw?.data ?? raw;
      const zh = String(res?.parse?.zh || "").trim();
      if (zh) { setZhEdit(zh); setZhMsg("已生成 AI 翻译，可继续修改后保存"); }
      else setZhMsg("AI 暂未给出译文，可手动填写");
    } catch (err) {
      setZhMsg(err?.message || "生成失败");
    } finally {
      setAiBusy(false);
    }
  };

  const saveZh = async () => {
    if (!sentenceId || zhSaving) return;
    setZhSaving(true);
    setZhMsg("");
    try {
      const raw = await api()?.paper?.sentenceZhSave?.({ sentenceId, zh: zhEdit.trim() });
      const res = raw?.data ?? raw;
      if (res?.ok === false) setZhMsg(res.message || "保存失败");
      else setZhMsg("已保存译文");
    } catch (err) {
      setZhMsg(err?.message || "保存失败");
    } finally {
      setZhSaving(false);
    }
  };

  const run = async () => {
    setBusy(true);
    setMessage("");
    try {
      const source = String(text || "").trim();
      const response = source
        ? await api().sentence.breakdownText({ text: source, zh: zhText })
        : await api().sentence.breakdown({ cardId });
      if (response?.ok) {
        setData(response);
        setOn(null);
      } else setMessage(response?.message || response?.code || "拆解失败");
    } catch (err) { setMessage(err?.message || "拆解失败"); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (!autoRun) return;
    if (!String(text || "").trim()) {
      setData(null);
      return;
    }
    setData(null);
    run();
    // 文本变化才重新拆解；run 依赖当前 props，无需重复声明
  }, [autoRun, text, zhText]);

  const parse = data?.parse || null;
  const blocks = parse ? sbBlocks(parse) : [];
  const usedKinds = SB_KIND_ORDER.filter((kind) => blocks.some((block) => block.kind === kind));
  const cur = on != null ? blocks[on] : null;
  const curPart = cur?.part != null ? parse.parts[cur.part] : null;

  return (
    <div className="tw-sentence-tool">
      <button type="button" className="tw-btn" onClick={run} disabled={busy}>
        {busy ? "拆解中…" : parse ? "重新拆解" : "长难句拆解（只读）"}
      </button>
      {message ? <span className="tw-muted">{message}</span> : null}
      {parse ? (
        <div className="sb-card">
          <div className="sb-head">
            <span>句子结构 · 点色块看作用</span>
            <span className="sb-source">{data.mode === "ai" ? "AI 解析" : data.mode === "cache" ? "缓存" : "规则解析"}</span>
          </div>

          <div className="sb-section">
            <div className="sb-section-title"><b>1</b>原句</div>
            <p className="sb-sentence">
              {blocks.map((block, index) => (
                <React.Fragment key={index}>
                  {block.opens.map((k) => <sup key={k} className="sb-num">{SB_NUM[k] || k + 1}</sup>)}
                  {block.kind ? (
                    <span
                      role="button"
                      tabIndex={0}
                      className={`sb-block ${SB_KINDS[block.kind].cls} ${on === index ? "is-on" : ""}`}
                      onClick={() => setOn(on === index ? null : index)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        setOn(on === index ? null : index);
                      }}
                    >
                      {block.text.trim()}
                    </span>
                  ) : block.text}
                </React.Fragment>
              ))}
            </p>
            {cur?.kind ? (
              <div className="sb-tip">
                <b>{cur.role}</b>
                {curPart?.of ? <span> · 修饰 <em>{curPart.of}</em></span> : null}
                {curPart?.note ? <span> · {curPart.note}</span> : null}
              </div>
            ) : null}
            <div className="sb-legend">
              {usedKinds.map((kind) => (
                <span key={kind}><i className={SB_KINDS[kind].cls} />{SB_KINDS[kind].label}</span>
              ))}
            </div>
          </div>

          <div className="sb-section">
            <div className="sb-section-title"><b>2</b>主干</div>
            <div className="sb-mainline">
              {(parse.main || []).map((piece, index) => (
                <React.Fragment key={index}>
                  {index > 0 ? <span className="sb-arrow">→</span> : null}
                  <span className={`sb-role ${SB_KINDS[sbMainKind(piece.r)].cls}`}>
                    <span className="sb-role-label">{piece.r}</span>
                    <span className="sb-role-text">{piece.t}</span>
                  </span>
                </React.Fragment>
              ))}
            </div>
          </div>

          {parse.zh ? (
            <div className="sb-section">
              <div className="sb-section-title"><b>3</b>译文</div>
              <p className="sb-zh">{parse.zh}</p>
            </div>
          ) : null}

          {parse.parts && parse.parts.length ? (
            <div className="sb-section">
              <div className="sb-section-title"><b>{parse.zh ? 4 : 3}</b>修饰成分 · {parse.parts.length} 处</div>
              <ol className="sb-parts">
                {parse.parts.map((piece, index) => (
                  <li key={index}>
                    <span className="sb-part-num">{SB_NUM[index] || index + 1}</span>
                    <div className="sb-part-body">
                      <div className="sb-part-meta">
                        <span className={`sb-role-tag ${SB_KINDS[sbPartKind(piece.r)].cls}`}>{piece.r}</span>
                        {piece.of ? <span>修饰 <em>{piece.of}</em></span> : null}
                        {piece.note ? <span>· {piece.note}</span> : null}
                      </div>
                      <p className={`sb-part-text ${SB_KINDS[sbPartKind(piece.r)].cls}`}>{piece.t}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {parse.points && parse.points.length ? (
            <div className="sb-section">
              <div className="sb-section-title"><b>{parse.zh ? (parse.parts?.length ? 5 : 4) : (parse.parts?.length ? 4 : 3)}</b>怎么拆</div>
              <ul className="sb-points">
                {parse.points.map((point, index) => <li key={index}>{point}</li>)}
              </ul>
            </div>
          ) : null}

          {sentenceId ? (
            <div className="sb-section sb-zh-section">
              <div className="sb-section-title">
                <b>{(parse.zh ? (parse.parts?.length ? 5 : 4) : (parse.parts?.length ? 4 : 3)) + (parse.points?.length ? 1 : 0)}</b>
                AI 翻译 · 可人工修改
              </div>
              <textarea
                className="tw-input sb-zh-edit"
                rows={3}
                maxLength={400}
                value={zhEdit}
                onChange={(event) => setZhEdit(event.target.value)}
                placeholder="点「生成 AI 翻译」得到初稿，也可直接手写，保存后作为练习参考"
                aria-label="AI 翻译"
              />
              <div className="sb-zh-actions">
                <button type="button" className="tw-btn tw-btn-ghost" disabled={aiBusy} onClick={genAiZh}>
                  {aiBusy ? "生成中…" : "生成 AI 翻译"}
                </button>
                <button type="button" className="tw-btn tw-btn-primary" disabled={zhSaving || !zhEdit.trim()} onClick={saveZh}>
                  {zhSaving ? "保存中…" : "保存译文"}
                </button>
                {zhMsg ? <span className="tw-muted">{zhMsg}</span> : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------ 记忆树 ------------------------------ */

const MT_STATE_TONE = ["is-new", "is-learn", "is-review", "is-relearn"];

function MemoryDot({ state }) {
  const level = Math.min(3, Math.max(0, Number(state) || 0));
  return <i className={`mt-dot ${MT_STATE_TONE[level]}`} title={STATE_LABELS[level]} />;
}

/* ------------------------------ 词汇星图（力导向思维导图） ------------------------------ */

// 星图胶囊文字实测：Georgia 加粗各字母宽窄差异大，按「字符数×系数」估算会顶出胶囊，
// 故用 canvas 量出真实宽度再定胶囊宽。两处（布局估算 / 渲染尺寸）共用同一度量。
const VSM_FONT_WORD = '600 13px Georgia, "Songti SC", serif';
const VSM_FONT_SUB = '400 10px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
// 中心词圆盘：词越大圆盘越大（有上限），字号再按圆内可用弦长自适应缩小，长词也能完整落在圆内
const VSM_CORE_FONT = '700 18px Georgia, "Songti SC", serif';
let __vsmMeasureCtx = null;
// 文本宽度缓存：布局（每簇两次估算）+ 渲染（节点/气泡/fit 各算一遍）会反复量同一批文字，
// canvas measureText 虽不慢但调用次数上百次，缓存后整套布局/重排几乎不再触发真实测量。
const __vsmMeasureCache = new Map();
const VSM_MEASURE_CACHE_MAX = 6000;
function vsmMeasureText(text, font) {
  const s = String(text || "");
  if (!s) return 0;
  const key = `${font}\u0001${s}`;
  const hit = __vsmMeasureCache.get(key);
  if (hit !== undefined) return hit;
  let w;
  try {
    if (!__vsmMeasureCtx) __vsmMeasureCtx = document.createElement("canvas").getContext("2d");
    __vsmMeasureCtx.font = font;
    w = __vsmMeasureCtx.measureText(s).width;
  } catch {
    w = s.length * 7.6; // 极端兜底（无 canvas）
  }
  if (__vsmMeasureCache.size >= VSM_MEASURE_CACHE_MAX) __vsmMeasureCache.clear();
  __vsmMeasureCache.set(key, w);
  return w;
}
// 按实测宽度截断文字并补省略号（圆形节点 / 圆盘内文字用，保证不顶出圆外）
function vsmTruncateToWidth(text, font, maxW) {
  const s = String(text || "");
  if (!s || maxW <= 0) return "";
  if (vsmMeasureText(s, font) <= maxW) return s;
  const ELL = "…";
  if (vsmMeasureText(ELL, font) > maxW) return "";
  let lo = 1;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (vsmMeasureText(s.slice(0, mid).trimEnd() + ELL, font) <= maxW) lo = mid;
    else hi = mid - 1;
  }
  // 去掉截断处残留的标点/空格，再补省略号
  return `${s.slice(0, lo).replace(/[\s,，;；、.·:：/]+$/, "")}${ELL}`;
}
// 一组圆的最小包围圆（近似求解：沿最远圆方向做次梯度下降；平方距离比较 + 递减步长，
// 100 次迭代半径误差 < 1px，耗时只有原来的三分之一左右）
function vsmEnclosingCircle(circles) {
  const n = circles.length;
  if (!n) return { cx: 0, cy: 0, r: 0 };
  if (n === 1) return { cx: circles[0].x, cy: circles[0].y, r: circles[0].r };
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i += 1) { cx += circles[i].x; cy += circles[i].y; }
  cx /= n; cy /= n;
  for (let it = 0; it < 100; it += 1) {
    let best = 0;
    let bd = -1;
    for (let i = 0; i < n; i += 1) {
      const c = circles[i];
      const dx = c.x - cx;
      const dy = c.y - cy;
      const d = Math.sqrt(dx * dx + dy * dy) + c.r;
      if (d > bd) { bd = d; best = i; }
    }
    const c = circles[best];
    const dx = c.x - cx;
    const dy = c.y - cy;
    const dl = Math.sqrt(dx * dx + dy * dy) || 1;
    const step = 8 / (1 + it * 0.14);
    cx += (dx / dl) * step;
    cy += (dy / dl) * step;
  }
  let r = 0;
  for (let i = 0; i < n; i += 1) {
    const c = circles[i];
    const dx = c.x - cx;
    const dy = c.y - cy;
    const d = Math.sqrt(dx * dx + dy * dy) + c.r;
    if (d > r) r = d;
  }
  return { cx, cy, r };
}
// 单词栏展开/收起时星图布局过渡：与抽屉滑入同一缓动曲线（cubic-bezier(0.4, 0, 0.2, 1)）
const VSM_NOTES_MS = 340;
const VSM_NOTES_EASE = (() => {
  const calc = (t, a, b) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
  const slope = (t, a, b) => (3 * (1 - 3 * b + 3 * a) * t + 2 * (3 * b - 6 * a)) * t + 3 * a;
  const x1 = 0.4; const y1 = 0; const x2 = 0.2; const y2 = 1;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 6; i += 1) {
      const d = slope(t, x1, x2);
      if (Math.abs(d) < 1e-6) break;
      t = Math.max(0, Math.min(1, t - (calc(t, x1, x2) - x) / d));
    }
    return calc(t, y1, y2);
  };
})();
// 簇摆放时枚举的 90 个方向（每 4° 一个），模块级预计算，避免每次布局重复算 sin/cos
const VSM_DIRS = (() => {
  const list = [];
  for (let deg = 0; deg < 360; deg += 4) {
    const tr = (deg * Math.PI) / 180;
    list.push({ ux: Math.cos(tr), uy: Math.sin(tr) });
  }
  return list;
})();
// 圆与圆之间保留的最小间隙（拖动挤开时的碰撞距离，与簇内排布同一量级）
const VSM_NODE_GAP = 6;
/**
 * 圆节点互不重叠的碰撞松弛：
 *  - pinned（Map: id → {x,y}）是正在被拖动的圆，固定在目标位置；其余圆被挤压推开；
 *  - 两个都没被拖动的圆重叠时各退一半；整群拖动（多个 pinned）时群内保持刚性、群外被推开；
 *  - center（{x,y,r}）是中心词圆盘，视为固定障碍，任何压上去的圆（包括被拖动的）都会被顶开；
 *  - base 传入上一帧的结果：被挤开的圆保持被挤开的状态继续往外让（若每帧都从拖动起点重算，
 *    整群拖过某个圆时它会反复被夹回原位，可能卡在两圆之间挤不出去）。
 */
function vsmResolveOverlaps({ ids, radii, base, pinned, center, iterations = 32 }) {
  const n = ids.length;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const fixed = new Uint8Array(n);
  const indexOf = new Map();
  for (let i = 0; i < n; i += 1) {
    const id = ids[i];
    const p = base[id] || center;
    xs[i] = p.x;
    ys[i] = p.y;
    indexOf.set(id, i);
  }
  if (pinned) {
    for (const [id, target] of pinned) {
      const i = indexOf.get(id);
      if (i !== undefined) { xs[i] = target.x; ys[i] = target.y; fixed[i] = 1; }
    }
  }
  const gap = VSM_NODE_GAP;
  const cR = center.r + gap;
  for (let it = 0; it < iterations; it += 1) {
    let maxOverlap = 0;
    for (let i = 0; i < n; i += 1) {
      const ri = radii[i];
      for (let j = i + 1; j < n; j += 1) {
        const dx = xs[j] - xs[i];
        const dy = ys[j] - ys[i];
        const need = ri + radii[j] + gap;
        const d2 = dx * dx + dy * dy;
        if (d2 >= need * need) continue;
        const fi = fixed[i];
        const fj = fixed[j];
        if (fi && fj) continue; // 整群拖动：群内相对位置保持刚性
        const d = Math.sqrt(d2);
        let ux; let uy;
        if (d < 0.001) { ux = 0.0995; uy = 0.995; } else { ux = dx / d; uy = dy / d; }
        const overlap = need - Math.max(d, 0.001);
        if (overlap > maxOverlap) maxOverlap = overlap;
        if (fi) {
          xs[j] += ux * overlap; ys[j] += uy * overlap;
        } else if (fj) {
          xs[i] -= ux * overlap; ys[i] -= uy * overlap;
        } else {
          const half = overlap * 0.5;
          xs[i] -= ux * half; ys[i] -= uy * half;
          xs[j] += ux * half; ys[j] += uy * half;
        }
      }
    }
    // 中心词圆盘：固定障碍。未拖动的圆各自沿径向被顶开；被拖动的圆（整群拖动时视为刚体）
    // 撞上时整体沿径向平移滑开，保持群内相对位置不变（否则会被中心顶散、群内互相重叠）。
    let pinPushX = 0;
    let pinPushY = 0;
    let pinPush = 0;
    for (let i = 0; i < n; i += 1) {
      const dx = xs[i] - center.x;
      const dy = ys[i] - center.y;
      const need = radii[i] + cR;
      const d2 = dx * dx + dy * dy;
      if (d2 >= need * need) continue;
      const d = Math.sqrt(d2);
      let ux; let uy;
      if (d < 0.001) { ux = 0.0995; uy = 0.995; } else { ux = dx / d; uy = dy / d; }
      const push = need - Math.max(d, 0.001);
      if (fixed[i]) {
        if (push > pinPush) { pinPush = push; pinPushX = ux * push; pinPushY = uy * push; }
      } else {
        xs[i] += ux * push;
        ys[i] += uy * push;
        if (push > maxOverlap) maxOverlap = push;
      }
    }
    if (pinPush > 0) {
      for (let i = 0; i < n; i += 1) {
        if (fixed[i]) { xs[i] += pinPushX; ys[i] += pinPushY; }
      }
      if (pinPush > maxOverlap) maxOverlap = pinPush;
    }
    if (maxOverlap < 0.05) break; // 全部圆都已互不重叠，提前结束
  }
  const out = { ...base };
  for (let i = 0; i < n; i += 1) out[ids[i]] = { x: xs[i], y: ys[i] };
  return out;
}
function vsmCoreMetrics(text, pos, gloss) {
  const word = String(text || "");
  const wordW = Math.max(1, vsmMeasureText(word, VSM_CORE_FONT));
  const needR = Math.sqrt(Math.pow(wordW / 2 + 9, 2) + 4);
  const discR = Math.max(36, Math.min(58, needR));
  const chord = Math.max(24, 2 * Math.sqrt(Math.max(1, discR * discR - 4)) - 16);
  const fontSize = Math.max(10.5, Math.min(18, (18 * chord) / wordW));
  const zh = pos ? stripLeadingPos(gloss || "") : (gloss || "");
  const rawSub = [pos, zh].filter(Boolean).join(" · ");
  const subMaxW = Math.max(24, 2 * Math.sqrt(Math.max(1, discR * discR - 196)) - 14);
  const sub = rawSub ? vsmTruncateToWidth(rawSub, VSM_FONT_SUB, subMaxW) : "";
  const outer = discR + 18;
  return {
    word, sub, fontSize, discR, outer,
    haloR: outer + 22,
    phonY: outer + 16,
    speakX: outer + 8,
    speakY: outer,
    markR: outer + 10,
  };
}

/**
 * 用一份记忆树数据算出星图布局：中心 = 当前词，各词群（同根词 / 各义项可替换 /
 * 易混 / 短语）各自排成紧凑矩形，再围绕中心词做放射状紧凑排布，
 * 集群之间按矩形包围盒互相避让，尽量贴近中心、不重叠。
 */
function layoutStar(model, width, height, sizeOf) {
  // 顶部让出搜索框高度，其余区域尽量铺满
  const padTop = 16;
  const padBottom = 16;
  const cx = width / 2;
  const cy = padTop + (height - padBottom - padTop) / 2;
  const pos = { [model.center.id]: { x: cx, y: cy } };
  const groups = { kin: [], variant: [], confusable: [] };
  const phrases = [];
  for (const node of model.nodes) {
    if (node.type === "root") continue;
    if (node.type === "phrase") { phrases.push(node); continue; }
    (groups[node.type] || groups.variant).push(node);
  }
  // —— 圆形节点 + 圆簇堆叠布局：每个「词群」各自团成一簇紧凑的圆，群间按圆避让 ——
  // 尺寸必须与渲染完全一致（同一套截断/度量规则），否则布局预留空间与真实圆形不符。
  const estimateBox = (node) => {
    if (typeof sizeOf === "function") {
      const box = sizeOf(node);
      if (box && box.width > 0 && box.height > 0) return { w: box.width, h: box.height };
    }
    const word = String(node.text || "");
    const sub = [node.pos, node.gloss].filter(Boolean).join(" · ");
    const textW = Math.max(vsmMeasureText(word, VSM_FONT_WORD), vsmMeasureText(sub, VSM_FONT_SUB));
    const d = Math.max(48, textW + 20);
    return { w: d, h: d };
  };
  // 把一个词群里的圆形节点「团」成紧凑的一簇：斥力松弛 + 轻微向心收拢（多起点取最紧），
  // 只算相对坐标与最小包围圆（每簇只算一次；干跑半径 / 正式摆放共用同一份结果）。
  const VSM_CLUSTER_GAP = 7;
  const VSM_CLUSTER_SEEDS = [0, 0.9];
  const VSM_CLUSTER_ITERS = 300;
  const VSM_CLUSTER_PULL = 0.03;
  const packLocal = (nodes) => {
    const n = nodes.length;
    const radii = new Array(n);
    for (let i = 0; i < n; i += 1) radii[i] = estimateBox(nodes[i]).w / 2;
    if (n === 1) return { radii, xs: [0], ys: [0], mec: { cx: 0, cy: 0, r: radii[0] } };
    const gap = VSM_CLUSTER_GAP;
    const order = radii.map((_, i) => i).sort((a, b) => radii[b] - radii[a]);
    const maxR = radii[order[0]];
    let best = null;
    for (const seed of VSM_CLUSTER_SEEDS) {
      const xs = new Array(n).fill(0);
      const ys = new Array(n).fill(0);
      for (let k = 0; k < n; k += 1) {
        const idx = order[k];
        const ang = k * 2.399963229728653 + seed; // 黄金角，初始即均匀散开
        const rad = maxR * 0.95 * Math.sqrt(k + 0.35);
        xs[idx] = Math.cos(ang) * rad;
        ys[idx] = Math.sin(ang) * rad;
      }
      for (let iter = 0; iter < VSM_CLUSTER_ITERS; iter += 1) {
        let mx = 0; let my = 0;
        for (let i = 0; i < n; i += 1) { mx += xs[i]; my += ys[i]; }
        mx /= n; my /= n;
        for (let i = 0; i < n; i += 1) {
          xs[i] += (mx - xs[i]) * VSM_CLUSTER_PULL;
          ys[i] += (my - ys[i]) * VSM_CLUSTER_PULL;
        }
        for (let i = 0; i < n; i += 1) {
          const ri = radii[i];
          for (let j = i + 1; j < n; j += 1) {
            const dx = xs[j] - xs[i];
            const dy = ys[j] - ys[i];
            const need = ri + radii[j] + gap;
            const d2 = dx * dx + dy * dy;
            if (d2 >= need * need) continue; // 平方比较，绝大多数对直接跳过（无需开方）
            const d = Math.sqrt(d2);
            let ux; let uy;
            if (d < 0.001) { ux = 0.0995; uy = 0.995; } else { ux = dx / d; uy = dy / d; }
            const push = (need - Math.max(d, 0.001)) * 0.5;
            xs[i] -= ux * push; ys[i] -= uy * push;
            xs[j] += ux * push; ys[j] += uy * push;
          }
        }
      }
      const circles = new Array(n);
      for (let i = 0; i < n; i += 1) circles[i] = { x: xs[i], y: ys[i], r: radii[i] };
      const mec = vsmEnclosingCircle(circles);
      if (!best || mec.r < best.mec.r) best = { xs, ys, mec };
    }
    // 松弛过程中「向心收拢」与「斥力推开」会形成平衡，大词群里会残留几像素的重叠：
    // 选定起点后再单独做几轮纯斥力分离（不再收拢），保证圆与圆之间真正留出间隙。
    for (let pass = 0; pass < 60; pass += 1) {
      let maxOverlap = 0;
      for (let i = 0; i < n; i += 1) {
        const ri = radii[i];
        for (let j = i + 1; j < n; j += 1) {
          const dx = best.xs[j] - best.xs[i];
          const dy = best.ys[j] - best.ys[i];
          const need = ri + radii[j] + gap;
          const d2 = dx * dx + dy * dy;
          if (d2 >= need * need) continue;
          const d = Math.sqrt(d2);
          const overlap = need - d;
          if (overlap > maxOverlap) maxOverlap = overlap;
          if (overlap <= 0.05) continue;
          let ux; let uy;
          if (d < 0.001) { ux = 0.0995; uy = 0.995; } else { ux = dx / d; uy = dy / d; }
          const push = overlap * 0.5;
          best.xs[i] -= ux * push; best.ys[i] -= uy * push;
          best.xs[j] += ux * push; best.ys[j] += uy * push;
        }
      }
      if (maxOverlap <= 0.05) break;
    }
    {
      const circles = new Array(n);
      for (let i = 0; i < n; i += 1) circles[i] = { x: best.xs[i], y: best.ys[i], r: radii[i] };
      best.mec = vsmEnclosingCircle(circles);
    }
    return { radii, xs: best.xs, ys: best.ys, mec: best.mec };
  };
  const placeCluster = (local, nodes, originX, originY) => {
    const { xs, ys, mec } = local;
    for (let i = 0; i < nodes.length; i += 1) {
      pos[nodes[i].id] = { x: originX + xs[i] - mec.cx, y: originY + ys[i] - mec.cy };
    }
  };
  // 中心词固定在画布正中（布局坐标；最终由自适应缩放居中到可视区域）
  pos[model.center.id] = { x: cx, y: cy };

  // 可替换各义项群
  const variantClusters = (() => {
    const gMap = new Map();
    for (const node of groups.variant) {
      const g = node.group == null ? 0 : node.group;
      if (!gMap.has(g)) gMap.set(g, []);
      gMap.get(g).push(node);
    }
    return [...gMap.keys()].sort((a, b) => a - b).map((k) => gMap.get(k));
  })();

  // 所有词群：同根词 → 各义项群 → 易混 → 短语，按顺序绕中心「辐射状」排布
  const clusters = [];
  if (groups.kin.length) clusters.push(groups.kin);
  variantClusters.forEach((list) => clusters.push(list));
  if (groups.confusable.length) clusters.push(groups.confusable);
  if (phrases.length) clusters.push(phrases);

  if (clusters.length) {
    // 各群只团一次，拿到相对坐标 + 包围圆半径；簇半径含虚线圆外沿的呼吸空间
    const pad = 7; // 虚线圆在节点外沿再留一点呼吸空间（渲染气泡用同一数值）
    const locals = clusters.map((list) => packLocal(list));
    const radii = locals.map((local) => local.mec.r + pad);
    const core = vsmCoreMetrics(model.center.text, model.center.pos, model.center.gloss);
    const rc = core.outer + 4;
    const gap = 10; // 簇与簇之间的最小间隙
    const labelPad = 12; // 簇顶部标签胶囊的高度余量
    const usableW = Math.max(1, width - 32);
    const usableH = Math.max(1, height - 30);
    // 贪心圆堆叠：按簇半径从大到小依次摆到中心四周——对每个簇枚举一圈角度，
    // 沿该方向外推到刚好不压住中心词与已放好的簇，取「让整图包围盒最贴合画布比例」的位置，
    // 这样缩放能尽量大、文字尽量清晰，同时簇与簇之间互不重叠。
    const order = clusters.map((_, i) => i).sort((a, b) => radii[b] - radii[a]);
    const offsets = new Array(clusters.length).fill(null);
    const placed = [];
    const coreHalf = core.outer + 12;
    const coreBottom = core.outer + 20;
    const bboxWith = (extra) => {
      let minX = -coreHalf;
      let maxX = coreHalf;
      let minY = -coreHalf;
      let maxY = coreBottom;
      const take = (c) => {
        const x0 = c.x - c.r; if (x0 < minX) minX = x0;
        const x1 = c.x + c.r; if (x1 > maxX) maxX = x1;
        const y0 = c.y - c.r - 13; if (y0 < minY) minY = y0; // 顶部标签
        const y1 = c.y + c.r; if (y1 > maxY) maxY = y1;
      };
      for (let i = 0; i < placed.length; i += 1) take(placed[i]);
      if (extra) take(extra);
      return { w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
    };
    for (const ci of order) {
      const R = radii[ci];
      if (!placed.length) {
        const first = { x: -(rc + gap + R), y: 0, r: R };
        offsets[ci] = first;
        placed.push(first);
        continue;
      }
      let best = null;
      for (let di = 0; di < VSM_DIRS.length; di += 1) {
        const { ux, uy } = VSM_DIRS[di];
        // 下方簇顶部的标签胶囊正对中心，需要多让出标签高度
        let d = rc + gap + R + (uy > 0.05 ? labelPad : 0);
        for (let step = 0; step < 220; step += 1) {
          const px = ux * d;
          const py = uy * d;
          let hit = false;
          for (let pi = 0; pi < placed.length; pi += 1) {
            const p = placed[pi];
            const need = R + p.r + gap + labelPad;
            const dx = px - p.x;
            const dy = py - p.y;
            const dd = Math.sqrt(dx * dx + dy * dy);
            if (dd < need) {
              d += Math.max(2, need - dd + 0.5);
              hit = true;
              break;
            }
          }
          if (!hit) break;
        }
        const cand = { x: ux * d, y: uy * d, r: R };
        const bb = bboxWith(cand);
        const fit = Math.min(usableW / bb.w, usableH / bb.h);
        if (!best || fit > best.fit + 1e-6) best = { fit, cand };
      }
      offsets[ci] = best.cand;
      placed.push(best.cand);
    }
    clusters.forEach((list, i) => placeCluster(locals[i], list, cx + offsets[i].x, cy + offsets[i].y));
  }
  return pos;
}

/* ============================================================
 * 星图视图记忆：把每个词的平移/缩放/节点摆放、以及图例显隐存到 localStorage，
 * 下次打开同一个词自动还原，免去每次重新调整界面。
 * 数据量很小（每个词几百字节~几 KB），按最近使用裁剪到 STAR_VIEW_MAX 个词，
 * 写入做 500ms 去抖、读只在打开词时一次 —— 对性能与内存影响可忽略。
 * ============================================================ */
const STAR_VIEW_KEY = "studystudio.vocabStarView.v1";
const STAR_VISIBLE_KEY = "studystudio.vocabVisible.v1";
const STAR_VIEW_MAX = 80;

function readStarViewMemory() {
  try {
    const raw = localStorage.getItem(STAR_VIEW_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}

function writeStarViewMemory(memory) {
  try {
    const ids = Object.keys(memory);
    if (ids.length > STAR_VIEW_MAX) {
      // 按最近使用时间裁剪，只保留最新的 STAR_VIEW_MAX 个词，避免无限增长
      ids.sort((a, b) => (memory[a].at || 0) - (memory[b].at || 0));
      for (const id of ids.slice(0, ids.length - STAR_VIEW_MAX)) delete memory[id];
    }
    localStorage.setItem(STAR_VIEW_KEY, JSON.stringify(memory));
  } catch { /* 隐私模式 / 超限时静默失败，不影响主流程 */ }
}

/* 去掉释义开头重复的词性前缀（如 "n. 装备" 里的 "n."），避免出现 "n. n. 装备" */
const POS_PREFIX_RE = /^\s*(?:adj|adv|abbr|aux|conj|pron|prep|num|art|det|int|modal|vt|vi|n|v|a)\b\.?\s*/i;
const stripLeadingPos = (text) => String(text || "").replace(POS_PREFIX_RE, "");

/* 自定义悬浮提示：替代浏览器原生 title；锚定在单词正上/正下方居中，字号更大、卡片更精致 */
const anchorOfEvent = (event) => {
  const el = event && event.currentTarget;
  const rect = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
  if (rect && (rect.width || rect.height)) {
    return { cx: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom };
  }
  const x = event ? event.clientX : 0;
  const y = event ? event.clientY : 0;
  return { cx: x, top: y, bottom: y };
};

const hoverTipBus = (() => {
  let state = { visible: false, anchor: { cx: 0, top: 0, bottom: 0 }, title: "", body: "", meta: "" };
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn(state));
  return {
    subscribe(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); },
    show(event, info) {
      state = {
        visible: true,
        anchor: anchorOfEvent(event),
        title: String((info && info.title) || ""),
        body: String((info && info.body) || ""),
        meta: String((info && info.meta) || ""),
      };
      emit();
    },
    move(event) {
      if (!state.visible) return;
      state = { ...state, anchor: anchorOfEvent(event) };
      emit();
    },
    hide() { state = { ...state, visible: false }; emit(); },
  };
})();

function HoverTipHost() {
  const [tip, setTip] = useState({ visible: false, anchor: { cx: 0, top: 0, bottom: 0 }, title: "", body: "", meta: "" });
  useEffect(() => hoverTipBus.subscribe(setTip), []);
  if (!tip.visible) return null;
  const maxW = 360;
  const pad = 12;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const a = tip.anchor || { cx: 0, top: 0, bottom: 0 };
  const estH = 30 + (tip.title ? 22 : 0) + (tip.body ? 24 : 0) + (tip.meta ? 20 : 0);
  // 纵向：优先放在单词正下方，紧贴英文；下方放不下则放到单词正上方
  const gap = 8;
  let top = a.bottom + gap;
  if (top + estH > vh - pad) top = Math.max(pad, a.top - estH - gap);
  // 横向：以单词中心对齐；贴近屏幕边缘时贴边对齐避免溢出
  let left = a.cx;
  let tx = "translateX(-50%)";
  if (a.cx - maxW / 2 < pad) { left = pad; tx = "translateX(0)"; }
  else if (a.cx + maxW / 2 > vw - pad) { left = vw - pad; tx = "translateX(-100%)"; }
  // 必须 Portal 到 body：祖先 .page-view 带 transform，会让 position:fixed 相对页面容器定位而整体偏移
  return createPortal(
    <div className="tr-hovertip" style={{ left, top, maxWidth: maxW, transform: tx }} role="tooltip">
      {tip.title ? <div className="tr-hovertip-word">{tip.title}</div> : null}
      {tip.body ? <div className="tr-hovertip-body">{tip.body}</div> : null}
      {tip.meta ? <div className="tr-hovertip-meta">{tip.meta}</div> : null}
    </div>,
    document.body,
  );
}

function VocabStarMap({ tree, activeCardId, onNavigate, visibleTypes, phonMap, glossMap, hidden, onToggleHidden, rootSense, enDefMap, notesOpen }) {
  const wrapRef = useRef(null);
  // 初始尺寸未知（0×0），由 layoutEffect 在首帧绘制前量出真实尺寸，避免先按默认尺寸白算一遍布局
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [positions, setPositions] = useState({});
  // 节点尺寸缓存（同一批 model / 词典数据只算一次）：布局、渲染、气泡、fit 共用，避免重复量文字
  const sizeMemoRef = useRef({ model: null, phonMap: null, glossMap: null, map: new Map() });
  const [scale, setScale] = useState(1);
  const [query, setQuery] = useState("");
  const dragRef = useRef(null);
  const suppressClickRef = useRef(false);
  // 拖拽优化：正在拖拽状态 / 当前拖拽节点 id / 当前生效的自适应缩放（供换算屏幕位移）
  const [dragging, setDragging] = useState(false);
  const [draggingId, setDraggingId] = useState("");
  const fitScaleRef = useRef(1);
  const frozenFitRef = useRef({ scale: 1, tx: 0, ty: 0 });
  // 画布平移：拖空白处移动整张星图
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const panRef = useRef(null);
  // 视图记忆：每个词各自的平移 / 缩放 / 节点摆放，持久化到 localStorage
  const [viewMemory] = useState(() => readStarViewMemory());
  const viewMemoryRef = useRef(viewMemory);
  const draggedRef = useRef(false);
  // 当前坐标的同步引用（拖动/补间每帧都要用最新值，不能等 state 重渲染）；补间动画句柄与上一次布局的上下文
  const positionsRef = useRef({});
  const tweenRef = useRef(0);
  // 单词栏展开/收起时的布局过渡句柄（与抽屉宽度动画同步的 rAF 补间）
  const notesAnimRef = useRef(0);
  const notesOpenPrevRef = useRef(notesOpen);
  const layoutMetaRef = useRef({ model: null, activeCardId: null, sig: null, w: 0, h: 0 });
  // 切换中心词：从记忆里还原该词的平移 / 缩放（没有记录则复位）
  useEffect(() => {
    const saved = viewMemoryRef.current[activeCardId];
    setPan(saved && saved.pan && typeof saved.pan.x === "number" ? saved.pan : { x: 0, y: 0 });
    setScale(saved && typeof saved.scale === "number" ? saved.scale : 1);
    draggedRef.current = false;
  }, [activeCardId]);

  const model = useMemo(() => {
    if (!tree || !tree.root) return null;
    const center = { id: "__root__", type: "root", text: tree.root.text || "", gloss: tree.root.hintZh || "", pos: tree.root.pos || "" };
    // 词性兜底：释义常带「a./n./vt./vi.」前缀，节点没自带词性时从中解析
    const posFromGloss = (gloss) => {
      const match = String(gloss || "").match(/^(adj|adv|prep|conj|pron|num|art|int|vt|vi|ad|a|n|v)\s*\./i);
      return match ? `${match[1].toLowerCase()}.` : "";
    };
    const nodes = [];
    const edges = [];
    let seq = 0;
    for (const branch of tree.branches || []) {
      for (const item of branch.items || []) {
        if (!item || !item.text) continue;
        const id = `${branch.type}:${seq}:${item.text}`;
        seq += 1;
        // 不再区分「待核验」：派生词已按拓展入库，统一视为已入库
        const status = "built";
        // 自带中文优先；但短语节点绝不用 glossMap（那是按单词拼出来的伪释义）兜底，
        // 只认卡片/推荐表达自带的中文，没有就留给 subTextOf 显示「短语」。
        const glossText = item.gloss
          || (branch.type === "phrase" ? "" : (glossMap?.[String(item.text || "").toLowerCase()] || ""));
        nodes.push({
          id,
          key: itemKey(branch.type, item.text),
          type: branch.type,
          text: item.text,
          gloss: glossText,
          note: item.note || "",
          pos: item.pos || posFromGloss(glossText) || "",
          isExtension: Boolean(item.isExtension),
          cardId: item.cardId || "",
          status,
          sourceLabel: item.sourceLabel || "",
          verifyStatus: item.verifyStatus || status,
          clickable: Boolean(item.cardId && item.cardId !== activeCardId),
        });
        edges.push({ from: center.id, to: id, type: branch.type });
      }
    }
    // 可替换表达：按中文释义自动聚类成若干「义群」，供星图分圈、单词栏分组展示。
    const variantNodes = nodes.filter((node) => node.type === "variant");
    if (variantNodes.length) {
      if (rootSense && Array.isArray(rootSense.senses) && rootSense.senses.length) {
        // 与右栏一致：按英英释义义项(1、2…)分圈，替换词全部并入最接近的义项，不再有「其它近义」
        const senseGroups = buildSenseGroups(rootSense, variantNodes, enDefMap);
        senseGroups.forEach((group, groupIndex) => {
          (group.words || []).forEach((node) => {
            if (!node) return;
            node.group = groupIndex;
            // 思维导图小圈标签用该义项中文（取前两个义项，避免过长被截断成「遗…」）
            const shortZh = String(group.zh || "")
              .split(/[；;、，,/]/).map((part) => part.trim()).filter(Boolean).slice(0, 2).join("/");
            node.groupLabel = shortZh || `义项${groupIndex + 1}`;
            node.groupSense = group.zh || "";
          });
        });
      } else {
        // 稳定兜底：没有中心词义项时，不要再按「每个词自己的中文」散成很多小圈（那是旧版观感，
        // 就是「先显示旧连接、再跳新连接」的根因）。统一并入「以中心词中文释义命名的单一义群」，
        // 首屏即与有义项时一致（一大簇），既快又不闪；等 rootSense 回来若确有多义才再细分。
        const centerGloss = String(center.gloss || "").replace(/^[a-zA-Z.\s]+/, "");
        const firstSeg = centerGloss.split(/[，,；;、/]/)[0].trim();
        const label = (firstSeg || "近义表达").slice(0, 6);
        variantNodes.forEach((node) => { node.group = 0; node.groupLabel = label; node.groupSense = ""; });
      }
    }
    return { center, nodes, edges };
  }, [tree, activeCardId, glossMap, rootSense, enDefMap]);

  // —— 可见性：右键隐藏的单词 + 图例关闭的分类，都不再参与布局/气泡/自适应缩放，
  //    剩余单词重新团簇铺满画布；显隐变化时用补间动画把节点平滑移到新位置 ——
  const hiddenSig = useMemo(() => {
    if (!hidden) return "";
    return Object.keys(hidden).filter((k) => hidden[k]).sort().join("\u0001");
  }, [hidden]);
  const visSig = ["kin", "variant", "phrase", "confusable"].map((t) => (!visibleTypes || visibleTypes[t] !== false ? "1" : "0")).join("");
  const visibleSig = `${visSig}|${hiddenSig}`;
  const visibleNodes = useMemo(() => {
    if (!model) return [];
    const hiddenSet = new Set(hiddenSig ? hiddenSig.split("\u0001") : []);
    return model.nodes.filter((node) => {
      if (visibleTypes && visibleTypes[node.type] === false) return false;
      if (node.key && hiddenSet.has(node.key)) return false;
      return true;
    });
  }, [model, visibleSig, visibleTypes, hidden, hiddenSig]);

  const applyPositions = (next) => {
    positionsRef.current = next;
    setPositions(next);
  };
  const stopTween = () => {
    if (tweenRef.current) { cancelAnimationFrame(tweenRef.current); tweenRef.current = 0; }
    if (notesAnimRef.current) { cancelAnimationFrame(notesAnimRef.current); notesAnimRef.current = 0; }
  };
  // 显隐切换后的布局过渡：从当前坐标缓动到新布局（被隐藏的节点留在 from 里原地淡出）
  const startTween = (from, to) => {
    stopTween();
    const ids = Object.keys(to);
    const t0 = performance.now();
    const DURATION = 380;
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const step = (now) => {
      const k = Math.min(1, Math.max(0, (now - t0) / DURATION));
      const e = ease(k);
      const next = { ...from };
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        const b = to[id];
        const a = from[id] || b;
        next[id] = k >= 1 ? b : { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
      }
      applyPositions(next);
      if (k < 1) tweenRef.current = requestAnimationFrame(step);
      else tweenRef.current = 0;
    };
    tweenRef.current = requestAnimationFrame(step);
  };
  useEffect(() => () => {
    if (tweenRef.current) cancelAnimationFrame(tweenRef.current);
    if (notesAnimRef.current) cancelAnimationFrame(notesAnimRef.current);
  }, []);

  // 画布挂载后（以及从「正在生成」切到有数据时）立刻量一次真实尺寸，在首帧绘制前完成布局
  const hasModel = Boolean(model);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (w > 0 && h > 0) setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
  }, [hasModel]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver((entries) => {
      // 单词栏展开/收起过渡期间：尺寸每帧由布局补间的 rAF 统一更新，避免重复 setState / 重排
      if (notesAnimRef.current) return;
      const box = entries[0]?.contentRect;
      if (!box || box.width <= 0 || box.height <= 0) return;
      const w = Math.round(box.width);
      const h = Math.round(box.height);
      // 尺寸四舍五入后未变化时不触发重渲染 / 重排
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasModel]);

  // 滚轮缩放：以画布中心为基准，放大后节点旁显示词性 + 中文释义
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      setScale((prev) => Math.max(0.55, Math.min(2.2, prev * (event.deltaY < 0 ? 1.12 : 0.9))));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasModel]);

  // 单词栏展开/收起后星图区的目标宽度（展开时让出右侧抽屉宽度，收起时恢复整列宽度；
  // 窄屏竖排时星图不让宽度，返回当前宽度 → 不做布局过渡）
  const measureTargetWidth = () => {
    const el = wrapRef.current;
    if (!el || !el.closest) return 0;
    const col = el.closest(".tr-graph-col");
    if (!col) return 0;
    if (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(max-width: 960px)").matches) {
      return Math.round(col.clientWidth);
    }
    if (!col.classList.contains("is-notes-open")) return Math.round(col.clientWidth);
    const notes = col.parentElement ? col.parentElement.querySelector(".tr-notes-col") : null;
    const notesW = notes ? notes.offsetWidth : 0;
    return Math.round(Math.max(120, col.clientWidth - notesW));
  };

  // 给定画布尺寸下的目标布局：布局算法 + 视图记忆还原（可选手动摆放）+ 互不重叠松弛
  const computeTargetLayout = (w, h, useMemory) => {
    const layout = layoutStar({ center: model.center, nodes: visibleNodes }, w, h, nodeSizeOf);
    const saved = viewMemoryRef.current[activeCardId];
    if (!useMemory || !saved || !saved.positions) return { target: layout, usedMemory: false };
    const target = { ...layout };
    for (const id of Object.keys(target)) {
      const s = saved.positions[id];
      // 只做宽松兜底（防止损坏的记忆把节点甩到天边）；布局坐标本身允许超出画布矩形，
      // 真正的可见范围由自适应缩放决定，不能按画布尺寸硬夹，否则重开时节点会往中间漂移。
      if (s && typeof s.x === "number" && typeof s.y === "number") {
        target[id] = {
          x: Math.max(-w / 2, Math.min(w * 1.5, s.x)),
          y: Math.max(-h / 2, Math.min(h * 1.5, s.y)),
        };
      }
    }
    const centerPos = target[model.center.id] || { x: w / 2, y: h / 2 };
    const coreM = vsmCoreMetrics(model.center.text, model.center.pos, model.center.gloss);
    // 记忆里的摆放可能来自旧版本拖拽（圆与圆有重叠）：恢复时先做一次互不重叠松弛（只针对可见圆）
    const relaxed = vsmResolveOverlaps({
      ids: visibleNodes.map((node) => node.id),
      radii: visibleNodes.map((node) => nodeSizeOf(node).radius),
      base: target,
      pinned: null,
      center: { x: centerPos.x, y: centerPos.y, r: coreM.outer },
    });
    return { target: relaxed, usedMemory: true };
  };

  // 布局放在 layoutEffect 里：在浏览器绘制前算出坐标，首帧就是排好的星图，不会先空一帧再「跳」出来
  useLayoutEffect(() => {
    if (!model || !size.w || !size.h) return;
    const prev = layoutMetaRef.current;
    const sameModel = prev.model === model && prev.activeCardId === activeCardId;
    const visChanged = prev.sig !== null && prev.sig !== visibleSig;
    // 单词栏展开/收起过渡期间尺寸每帧都在变：不重排，由下面的 notesOpen 过渡统一驱动坐标与缩放
    if (notesAnimRef.current && sameModel && !visChanged) return;
    if (notesAnimRef.current) { cancelAnimationFrame(notesAnimRef.current); notesAnimRef.current = 0; }
    // 拖动过程中只发生尺寸变化（如过渡被打断后剩余的宽度变化）时不重排，避免打断手势
    if (dragRef.current && sameModel && !visChanged && (prev.w !== size.w || prev.h !== size.h)) return;
    // 只对「可见」的单词做布局：隐藏的单词不再占位，剩余单词重新团簇，自适应缩放随之放大铺满画布；
    // 显隐变化时强制用新布局（不沿用旧的手动摆放，否则隐藏后仍留着空洞），其余情况按记忆还原手动摆放
    const { target, usedMemory } = computeTargetLayout(size.w, size.h, !(sameModel && visChanged));
    if (usedMemory) draggedRef.current = true;
    const from = positionsRef.current;
    const sameSize = prev.w === size.w && prev.h === size.h;
    if (sameModel && sameSize && visChanged && Object.keys(from).length > 0) {
      // 显隐切换：保留当前画面，平滑过渡到新布局（被隐藏的单词留在原地淡出）
      startTween(from, target);
    } else {
      stopTween();
      // 同一中心词下保留仍隐藏节点的旧坐标（不可见，仅用于淡出/再显示时平滑过渡）；换词则整体重置
      applyPositions(sameModel ? { ...from, ...target } : { ...target });
    }
    layoutMetaRef.current = { model, activeCardId, sig: visibleSig, w: size.w, h: size.h };
  }, [model, visibleSig, size.w, size.h, activeCardId]);

  // 单词栏展开/收起：星图区宽度与抽屉同步缓动（CSS padding-right 过渡），这里只按目标宽度算一次新布局，
  // 再用 rAF 把节点从当前坐标补间到新布局；每帧按画布真实宽度更新 size（自适应缩放随之平滑变化），
  // 过渡期间不再跑 layoutStar，所以既自然又不卡。
  useLayoutEffect(() => {
    if (notesOpenPrevRef.current === notesOpen) return;
    notesOpenPrevRef.current = notesOpen;
    if (!model || !size.w || !size.h) return;
    const el = wrapRef.current;
    if (!el) return;
    const targetW = measureTargetWidth();
    if (!targetW || targetW === size.w) return;
    const { target } = computeTargetLayout(targetW, size.h, true);
    const from = positionsRef.current;
    if (!from || !Object.keys(from).length) { applyPositions(target); return; }
    if (notesAnimRef.current) { cancelAnimationFrame(notesAnimRef.current); notesAnimRef.current = 0; }
    if (tweenRef.current) { cancelAnimationFrame(tweenRef.current); tweenRef.current = 0; }
    const ids = Object.keys(target);
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, Math.max(0, (now - t0) / VSM_NOTES_MS));
      const e = VSM_NOTES_EASE(k);
      const rect = el.getBoundingClientRect();
      const cw = Math.round(rect.width) || size.w;
      const ch = Math.round(rect.height) || size.h;
      const next = { ...from };
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        const b = target[id];
        const a = from[id] || b;
        next[id] = k >= 1 ? b : { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
      }
      if (k >= 1) {
        notesAnimRef.current = 0;
        layoutMetaRef.current = { model, activeCardId, sig: visibleSig, w: cw, h: ch };
      } else {
        notesAnimRef.current = requestAnimationFrame(step);
      }
      positionsRef.current = next;
      setSize((prev) => (prev.w === cw && prev.h === ch ? prev : { w: cw, h: ch }));
      setPositions(next);
    };
    notesAnimRef.current = requestAnimationFrame(step);
  }, [notesOpen]);

  // 去抖保存视图：平移/缩放始终保存；节点摆放仅在用户拖动过时保存（避免把默认布局存进去）
  useEffect(() => {
    if (!model) return undefined;
    const timer = setTimeout(() => {
      const memory = viewMemoryRef.current;
      const entry = { at: Date.now(), pan, scale };
      if (draggedRef.current) entry.positions = positions;
      memory[activeCardId] = { ...(memory[activeCardId] || {}), ...entry };
      writeStarViewMemory(memory);
    }, 500);
    return () => clearTimeout(timer);
  }, [model, positions, pan, scale, activeCardId, dragging]);

  // 通用拖拽：entries = [{id, origX, origY}]，可单个节点、也可整类/整义群气泡（一次拖动整组单词）
  const beginDrag = (event, entries, meta = {}) => {
    // 仅左键拖动；右键交给 onContextMenu 做「屏蔽/恢复」，避免右键误触发拖拽而吞掉菜单
    if (event.button !== 0) return;
    event.stopPropagation();
    if (!entries || !entries.length) return;
    stopTween(); // 布局过渡动画进行中被打断时，从当前画面接着拖
    // 碰撞松弛所需的静态数据：所有可见圆的 id/半径、拖动起点坐标快照、中心词圆盘（固定障碍）
    const radii = visibleNodes.map((node) => nodeSizeOf(node).radius);
    const live = positionsRef.current;
    const centerPos = live[model.center.id] || { x: size.w / 2, y: size.h / 2 };
    const coreM = vsmCoreMetrics(model.center.text, model.center.pos, model.center.gloss);
    // 可拖动的范围：当前自适应缩放（拖动期间冻结）下画布实际可见的布局坐标区域，
    // 这样大圆/小圆都能拖到画布任意位置，又不会因为布局坐标超出画布而被错误地夹回中间。
    const fit = frozenFitRef.current;
    const fs = fit.scale || 1;
    const view = {
      x0: (16 - fit.tx) / fs,
      x1: (size.w - 34 - fit.tx) / fs,
      y0: (14 - fit.ty) / fs,
      y1: (size.h - 26 - fit.ty) / fs,
    };
    dragRef.current = {
      entries,
      node: meta.node || null,
      startX: event.clientX,
      startY: event.clientY,
      eff: Math.max(0.0001, fitScaleRef.current * scale),
      moved: false,
      ids: visibleNodes.map((node) => node.id),
      radii,
      radiusOf: new Map(visibleNodes.map((node, i) => [node.id, radii[i]])),
      live,
      view,
      center: { x: centerPos.x, y: centerPos.y, r: coreM.outer },
    };
    setDragging(true);
    setDraggingId(meta.dragId || entries[0].id);
    // 指针捕获：拖到画布外也能继续跟手，松手才结束
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 少数环境不支持捕获 */ }
  };
  const onPointerDown = (event, node) => {
    const start = positions[node.id];
    if (!start) return;
    beginDrag(event, [{ id: node.id, origX: start.x, origY: start.y }], { node, dragId: node.id });
  };
  // 拖分类 / 义群虚线气泡：带着圈内单词一起平移
  const onBubblePointerDown = (event, bubble) => {
    const ids = Array.isArray(bubble.groupIds)
      ? bubble.groupIds
      : visibleNodes.filter((node) => node.type === bubble.type).map((node) => node.id);
    const entries = ids.map((id) => {
      const p = positions[id];
      return p ? { id, origX: p.x, origY: p.y } : null;
    }).filter(Boolean);
    beginDrag(event, entries, { dragId: `group:${bubble.type}` });
  };
  // 拖空白处 → 平移整张星图（节点/中心词按在自身时会阻止冒泡，不会误触发平移）
  const onCanvasPointerDown = (event) => {
    panRef.current = { startX: event.clientX, startY: event.clientY, ox: pan.x, oy: pan.y };
    setPanning(true);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 忽略 */ }
  };
  const onPointerMove = (event) => {
    const drag = dragRef.current;
    if (drag) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
      if (!drag.moved) return;
      // 被拖动的圆整体刚性平移（整群拖动不散架），并限制在画布可见范围内；
      // 其余圆由碰撞松弛挤开，互不重叠。
      const v = drag.view;
      let ddx = dx / drag.eff;
      let ddy = dy / drag.eff;
      let loX = -Infinity;
      let hiX = Infinity;
      let loY = -Infinity;
      let hiY = Infinity;
      for (const entry of drag.entries) {
        const r = drag.radiusOf.get(entry.id) || 0;
        loX = Math.max(loX, v.x0 + r - entry.origX);
        hiX = Math.min(hiX, v.x1 - r - entry.origX);
        loY = Math.max(loY, v.y0 + r - entry.origY);
        hiY = Math.min(hiY, v.y1 - r - entry.origY);
      }
      if (loX > hiX) { const mid = (loX + hiX) / 2; loX = mid; hiX = mid; }
      if (loY > hiY) { const mid = (loY + hiY) / 2; loY = mid; hiY = mid; }
      ddx = Math.max(loX, Math.min(hiX, ddx));
      ddy = Math.max(loY, Math.min(hiY, ddy));
      const moves = new Map();
      for (const entry of drag.entries) {
        moves.set(entry.id, { x: entry.origX + ddx, y: entry.origY + ddy });
      }
      const next = vsmResolveOverlaps({
        ids: drag.ids,
        radii: drag.radii,
        base: drag.live,
        pinned: moves,
        center: drag.center,
      });
      drag.live = next;
      applyPositions(next);
      return;
    }
    const p = panRef.current;
    if (!p) return;
    setPan({ x: p.ox + (event.clientX - p.startX), y: p.oy + (event.clientY - p.startY) });
  };
  const onPointerUp = () => {
    if (dragRef.current) {
      const moved = Boolean(dragRef.current.moved);
      const nd = dragRef.current.node;
      suppressClickRef.current = moved;
      if (moved) draggedRef.current = true;
      dragRef.current = null;
      setDragging(false);
      setDraggingId("");
      // 真实鼠标点击时浏览器常不派发 click（SVG + 指针捕获会吞掉），
      // 因此在「没有发生拖动」的手势结束时直接触发跳转，保证点单词一定能切换。
      if (!moved && nd && nd.clickable && onNavigate) onNavigate(nd.cardId);
    }
    if (panRef.current) {
      panRef.current = null;
      setPanning(false);
    }
  };
  if (!model) return <div className="vsm vsm-empty">正在生成思维导图…</div>;
  const rootPos = positions[model.center.id];
  const cx = size.w / 2;
  const cy = size.h / 2;
  const isVisible = (type) => !visibleTypes || visibleTypes[type] !== false;
  // 隐藏的单词/分类仍保留在渲染树里（按 is-off 淡出），但已不参与布局/气泡/自适应缩放；
  // 它们的位置停在隐藏前的坐标（positions 里保留），重新显示时会平滑过渡到新布局位置。
  const allNodes = model.nodes;
  // 拖拽中的节点排在最后渲染，确保它盖在其它节点之上
  const renderNodes = draggingId
    ? [...allNodes.filter((node) => node.id !== draggingId), ...allNodes.filter((node) => node.id === draggingId)]
    : allNodes;
  const gTransform = `translate(${pan.x} ${pan.y}) translate(${cx} ${cy}) scale(${scale}) translate(${-cx} ${-cy})`;
  const normQuery = query.trim().toLowerCase();
  const isDim = (text) => Boolean(normQuery) && !String(text).toLowerCase().includes(normQuery);
  const nodeById = new Map(model.nodes.map((node) => [node.id, node]));
  // 某个单词连接是否被右键隐藏
  const isNodeHidden = (node) => Boolean(hidden && node && node.key && hidden[node.key]);

  // 取单词音标（由上层用本地词典批量拉取）
  const phonOf = (text) => phonMap?.[String(text || "").toLowerCase()] || "";
  // 取中文释义（上层用本地词典批量拉取，补足没有自带中文的短语）
  const glossOf = (text) => glossMap?.[String(text || "").toLowerCase()] || "";
  // 节点副标题：短语优先显示中文释义（不再塞长串音标导致显示不全/看不到中文）；
  // 单词显示「音标 · 词性 · 中文」；待建 / 推导显示状态标签
  const subTextOf = (node) => {
    // 不再显示「待核验 / 待建」之类的状态文案，派生词已统一按拓展入库
    // 短语：只用短语自带的中文释义，绝不用单词词典拼出的错误/串词释义；没有就显示「短语」标签
    if (node.type === "phrase") {
      const pz = node.gloss || "";
      if (!pz) return "短语";
      return pz.length > 24 ? `${pz.slice(0, 23)}…` : pz;
    }
    const zhRaw = node.gloss || glossOf(node.text) || "";
    // 词性已在前面单独展示时，去掉中文释义里重复的词性前缀，避免出现「n. n. 装备」
    const zh = node.pos ? stripLeadingPos(zhRaw) : zhRaw;
    // 优先展示「词性 + 中文释义」；没有中文再退回音标；两者都没有则显式提示「释义待补充」
    let full;
    if (zh) full = [node.pos, zh].filter(Boolean).join(" ").trim();
    else {
      const ph = phonOf(node.text);
      full = ph ? [ph, node.pos].filter(Boolean).join(" · ") : "释义待补充";
    }
    return full.length > 18 ? `${full.slice(0, 17)}…` : full;
  };
  const truncWord = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
  // 中心词圆盘几何（渲染 / 布局 / 自适应缩放共用）：圆盘半径随词长自适应，字号再按弦长缩放
  const core = vsmCoreMetrics(model.center.text, model.center.pos, model.center.gloss);
  // 圆形节点尺寸（渲染 / 布局 / 自适应缩放共用）：半径由「单词行」与「释义行」两处弦长共同决定，
  // 释义按圆内可用宽度截断，保证文字完整落在圆内不顶边。
  const VSM_NODE_MIN_R = 24;
  const VSM_NODE_SUB_R = 38; // 有释义时至少保证能放下约 6 个中文字
  const nodeSizeOf = (node) => {
    const memo = sizeMemoRef.current;
    if (memo.model !== model || memo.phonMap !== phonMap || memo.glossMap !== glossMap) {
      memo.model = model;
      memo.phonMap = phonMap;
      memo.glossMap = glossMap;
      memo.map = new Map();
    }
    const cached = memo.map.get(node.id);
    if (cached) return cached;
    const isPhrase = node.type === "phrase";
    const word = truncWord(node.text, isPhrase ? 26 : 18);
    const rawSub = subTextOf(node);
    const hasSub = Boolean(rawSub);
    const wordW = vsmMeasureText(word, VSM_FONT_WORD);
    // 单词行在 y=-3 处，半径至少要容纳单词宽度
    let r = Math.max(Math.sqrt(Math.pow(wordW / 2 + 9, 2) + 9), hasSub ? VSM_NODE_SUB_R : VSM_NODE_MIN_R);
    let sub = "";
    if (hasSub) {
      // 释义行在 y=+10 处：先按当前半径算可用弦长截断，再用截断后的宽度反推半径（只增不减）
      let allowed = Math.max(30, 2 * Math.sqrt(Math.max(1, r * r - 100)) - 18);
      sub = vsmTruncateToWidth(rawSub, VSM_FONT_SUB, allowed);
      const subW = vsmMeasureText(sub, VSM_FONT_SUB);
      const needR = Math.sqrt(Math.pow(subW / 2 + 9, 2) + 100);
      if (needR > r) {
        r = needR;
        allowed = Math.max(30, 2 * Math.sqrt(Math.max(1, r * r - 100)) - 18);
        sub = vsmTruncateToWidth(rawSub, VSM_FONT_SUB, allowed);
      }
    }
    const d = Math.ceil(r * 2);
    const result = { word, sub, hasSub, width: d, height: d, radius: d / 2 };
    memo.map.set(node.id, result);
    return result;
  };

  // 词群包围圆：用最小包围圆紧贴这一簇节点（与布局 packCluster 同一套算法）。
  // 只按传入的（可见）节点计算：隐藏的单词不再撑大气泡。
  const circleBubbleOf = (nodes) => {
    const list = [];
    for (const node of nodes) {
      const p = positions[node.id];
      if (!p) continue;
      list.push({ x: p.x, y: p.y, r: nodeSizeOf(node).radius });
    }
    if (!list.length) return null;
    const mec = vsmEnclosingCircle(list);
    return { cx: mec.cx, cy: mec.cy, r: Math.max(30, mec.r + 7), n: list.length };
  };

  // 分类气泡：给每类关联词各套一圈「对应分类色」的虚线圆
  const categoryBubbles = [];
  if (rootPos) {
    const typeMeta = [
      { type: "kin", label: "同根词" },
      { type: "phrase", label: "短语" },
      { type: "confusable", label: "易混" },
    ];
    for (const meta of typeMeta) {
      const bubble = circleBubbleOf(visibleNodes.filter((node) => node.type === meta.type));
      if (!bubble) continue;
      categoryBubbles.push({ type: meta.type, label: meta.label, ...bubble });
    }
  }

  // 可替换表达：按中文义群各画一个虚线圆（保留分类色），圆上方显示该义群中文
  const variantBubbles = [];
  if (rootPos) {
    const byGroup = new Map();
    visibleNodes.filter((node) => node.type === "variant").forEach((node) => {
      const gid = node.group == null ? 0 : node.group;
      if (!byGroup.has(gid)) byGroup.set(gid, { label: node.groupLabel || "可替换", ids: [] });
      byGroup.get(gid).ids.push(node.id);
    });
    for (const group of byGroup.values()) {
      const bubble = circleBubbleOf(group.ids.map((id) => nodeById.get(id)).filter(Boolean));
      if (!bubble) continue;
      variantBubbles.push({ type: "variant", label: group.label, ...bubble, groupIds: group.ids });
    }
    // 不再额外套一个大「可替换表达」外圈：外圈尽量少，各义项小圈彼此分开即可
  }

  // 自适应缩放：把整张图（节点 + 中心 + 词族气泡 + 音标）等比放大/居中到可用区域，
  // 让内容真正铺满图列，而不是缩在中间一小块。
  let fitScale = 1;
  let fitTx = 0;
  let fitTy = 0;
  if (rootPos) {
    const coreHalf = core.outer + 12;
    let minX = rootPos.x - coreHalf;
    let maxX = rootPos.x + coreHalf;
    let minY = rootPos.y - coreHalf;
    let maxY = rootPos.y + core.phonY + 8;
    const addBox = (x0, y0, x1, y1) => {
      minX = Math.min(minX, x0); maxX = Math.max(maxX, x1);
      minY = Math.min(minY, y0); maxY = Math.max(maxY, y1);
    };
    for (const bubble of [...categoryBubbles, ...variantBubbles]) {
      // 顶部多留 13px 给气泡上沿的标签胶囊，避免标签被裁切
      addBox(bubble.cx - bubble.r, bubble.cy - bubble.r - 13, bubble.cx + bubble.r, bubble.cy + bubble.r);
    }
    // 只把可见单词算进包围盒：隐藏单词后剩余单词能整体放大铺满画布
    visibleNodes.forEach((node) => {
      const p = positions[node.id];
      if (!p) return;
      const { width } = nodeSizeOf(node);
      addBox(p.x - width / 2, p.y - width / 2, p.x + width / 2, p.y + width / 2);
    });
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const uL = 16;
    const uT = 14;
    // 右侧留出抽拉手柄「单词栏/收起」的宽度，底部留出操作提示文字的高度，避免遮挡最右/最下的词
    const uR = size.w - 34;
    const uB = size.h - 26;
    const rawFit = Math.min((uR - uL) / bw, (uB - uT) / bh);
    // 下限放宽到 0.46：单词栏展开导致可用宽度变窄时，整图可继续等比缩小，避免溢出/重叠；
    // 上限 1.35：紧凑布局下小词图不会因内容少而被放得过大
    fitScale = Math.max(0.46, Math.min(1.35, rawFit));
    const bcx = (minX + maxX) / 2;
    const bcy = (minY + maxY) / 2;
    fitTx = (uL + uR) / 2 - fitScale * bcx;
    fitTy = (uT + uB) / 2 - fitScale * bcy;
  }
  // 拖拽期间冻结自适应缩放：否则节点一移动，整张图的 fit 会实时重算，画面随手指缩放抖动。
  if (!dragging) frozenFitRef.current = { scale: fitScale, tx: fitTx, ty: fitTy };
  const effFit = dragging ? frozenFitRef.current : { scale: fitScale, tx: fitTx, ty: fitTy };
  fitScaleRef.current = effFit.scale;
  const fitTransform = `translate(${effFit.tx.toFixed(2)} ${effFit.ty.toFixed(2)}) scale(${effFit.scale.toFixed(3)})`;

  return (
    <div className="vsm">
      <div className="vsm-topbar">
        <input
          className="vsm-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索已入库单词…"
          aria-label="搜索已入库单词"
        />
        {/* 缩放控件放在顶栏右侧，不再悬浮在画布右下角压住最右侧的单词 */}
        <div className="vsm-zoom">
          <button type="button" onClick={() => setScale((s) => Math.max(0.55, s / 1.15))} title="缩小">－</button>
          <button type="button" className="vsm-zoom-reset" onClick={() => {
            setScale(1);
            setPan({ x: 0, y: 0 });
            draggedRef.current = false;
            stopTween();
            if (model) applyPositions(layoutStar({ center: model.center, nodes: visibleNodes }, size.w, size.h, nodeSizeOf));
            const memory = viewMemoryRef.current;
            delete memory[activeCardId];
            writeStarViewMemory(memory);
          }} title="恢复默认视图（并清除该词的记忆）">{Math.round(scale * 100)}%</button>
          <button type="button" onClick={() => setScale((s) => Math.min(2.2, s * 1.15))} title="放大">＋</button>
        </div>
      </div>
      <div className="vsm-canvas" ref={wrapRef}>
      <svg className={`vsm-svg${panning ? " is-panning" : ""}`} width={size.w} height={size.h} onPointerDown={onCanvasPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <defs>
          <radialGradient id="vsmRootHalo" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--vsm-core-glow, #f3b8c4)" stopOpacity="0.5" />
            <stop offset="100%" stopColor="var(--vsm-core-glow, #f3b8c4)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g transform={gTransform}>
          <g key={activeCardId} className="vsm-stage">
            <g transform={fitTransform}>
            {/* 关系边：颜色 + 线型区分关系类型 */}
            <g className="vsm-edges">
              {rootPos ? model.edges.map((edge, index) => {
                const a = positions[edge.from];
                const b = positions[edge.to];
                if (!a || !b) return null;
                const target = nodeById.get(edge.to);
                const candidate = target && target.status !== "built";
                const off = !isVisible(edge.type) || (target ? isNodeHidden(target) : false);
                return (
                  <line
                    key={index}
                    x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                    className={`vsm-edge is-${edge.type}${candidate ? " is-candidate" : ""}${target && isDim(target.text) ? " is-dim" : ""}${off ? " is-off" : ""}`}
                  />
                );
              }) : null}
            </g>

            {/* 分类 / 义群虚线气泡：可整体拖动（带圈内单词一起）；中文标签单独在上层渲染，避免被中心词遮住 */}
            {[...categoryBubbles, ...variantBubbles].map((bubble, bi) => {
              const off = !isVisible(bubble.type);
              return (
                <g
                  key={`${bubble.type}-${bi}`}
                  className={`vsm-family is-${bubble.type}${off ? " is-off" : ""}`}
                  style={off ? undefined : { cursor: "grab" }}
                  onPointerDown={off ? undefined : (event) => onBubblePointerDown(event, bubble)}
                >
                  <circle cx={bubble.cx} cy={bubble.cy} r={bubble.r} className="vsm-family-bubble" />
                </g>
              );
            })}

            {/* 关系节点 */}
            {renderNodes.map((node) => {
              const p = positions[node.id];
              if (!p) return null;
              const { word, sub, hasSub, width, height } = nodeSizeOf(node);
              const dim = isDim(node.text);
              const isDragged = draggingId === node.id;
              const off = !isVisible(node.type) || isNodeHidden(node);
              return (
                <g
                  key={node.id}
                  className={`vsm-node is-${node.type} is-${node.status}${node.clickable ? " is-clickable" : ""}${dim ? " is-dim" : ""}${isDragged ? " is-dragging" : ""}${off ? " is-off" : ""}`}
                  transform={`translate(${p.x},${p.y})`}
                  onPointerDown={off ? undefined : (event) => onPointerDown(event, node)}
                  onContextMenu={(event) => {
                    // 与单词栏右键一致：右键「屏蔽/恢复」该词连接（隐藏时也可右键恢复）
                    if (!isVisible(node.type) || !node.key || !onToggleHidden) return;
                    event.preventDefault();
                    onToggleHidden(node.key);
                  }}
                  onMouseEnter={off ? undefined : (event) => {
                    const zhRaw = node.gloss || (node.type === "phrase" ? "" : glossOf(node.text)) || "";
                    const zh = node.pos ? stripLeadingPos(zhRaw) : zhRaw;
                    hoverTipBus.show(event, {
                      title: node.text,
                      body: zh || "释义待补充",
                      meta: [node.pos, phonOf(node.text), node.note].filter(Boolean).join(" · "),
                    });
                  }}
                  onMouseMove={off ? undefined : hoverTipBus.move}
                  onMouseLeave={off ? undefined : hoverTipBus.hide}
                >
                  <g className="vsm-node-pop">
                    <circle r={width / 2} className="vsm-pill" />
                    <text className="vsm-pill-text" textAnchor="middle" y={hasSub ? -3 : 4}>{word}</text>
                    {hasSub ? <text className="vsm-pill-sub" textAnchor="middle" y="10">{sub}</text> : null}
                    <g
                      className="vsm-speak"
                      transform={`translate(${(width / 2 - 10) * 0.7071},${-(width / 2 - 10) * 0.7071})`}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => { event.stopPropagation(); speakText(node.text); }}
                    >
                      <title>朗读 {node.text}</title>
                      <circle r="8.5" className="vsm-speak-bg" />
                      <svg x="-4.6" y="-4.6" width="9.2" height="9.2" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="vsm-speak-svg">
                        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                        <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                      </svg>
                    </g>
                  </g>
                </g>
              );
            })}

            {/* 中心词：双层同心圆环 + 词性 + 中文 + 音标 */}
            {rootPos ? (
              <g
                className={`vsm-root${draggingId === model.center.id ? " is-dragging" : ""}`}
                transform={`translate(${rootPos.x},${rootPos.y})`}
                onPointerDown={(event) => onPointerDown(event, { id: model.center.id, type: "root" })}
              >
                <circle r={core.haloR} fill="url(#vsmRootHalo)" />
                <g className="vsm-core-pop">
                  <circle r={core.outer} className="vsm-core-ring-outer" />
                  <circle r={core.outer - 6} className="vsm-core-ring-mid" />
                  <circle r={core.outer - 12} className="vsm-core-ring-inner" />
                  <circle r={core.discR} className="vsm-core-disc" />
                  <text className="vsm-core-text" textAnchor="middle" y="-2" style={{ fontSize: `${core.fontSize.toFixed(1)}px` }}>{core.word}</text>
                  {core.sub ? (
                    <text className="vsm-core-sub" textAnchor="middle" y="14">{core.sub}</text>
                  ) : null}
                </g>
                {phonOf(model.center.text) ? (
                  <text className="vsm-core-phon" textAnchor="middle" y={core.phonY}>{phonOf(model.center.text)}</text>
                ) : null}
                <g
                  className="vsm-core-speak"
                  transform={`translate(${core.speakX},${core.speakY})`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => { event.stopPropagation(); speakText(model.center.text); }}
                >
                  <title>朗读 {model.center.text}</title>
                  <circle r="13" className="vsm-speak-bg" />
                  <svg x="-7" y="-7" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="vsm-speak-svg">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                </g>
              </g>
            ) : null}

            {/* 义群/分类中文标签：单独放在最上层，避免被中心词或节点遮挡 */}
            {rootPos ? [...categoryBubbles, ...variantBubbles].map((bubble, bi) => {
              const off = !isVisible(bubble.type);
              const isVariantGroup = bubble.type === "variant";
              const labelText = isVariantGroup
                ? `${bubble.label.length > 10 ? `${bubble.label.slice(0, 10)}…` : bubble.label} · ${bubble.n}`
                : `${bubble.label} · ${bubble.n}`;
              const labelW = Math.max(48, labelText.length * 11 + 12);
              return (
                <g
                  key={`lbl-${bubble.type}-${bi}`}
                  className={`vsm-family-label-layer is-${bubble.type}${off ? " is-off" : ""}`}
                  transform={`translate(${bubble.cx},${bubble.cy - bubble.r - 2})`}
                  style={{ pointerEvents: "none" }}
                >
                  <rect x={-labelW / 2} y="-11" width={labelW} height="22" rx="11" className="vsm-family-chip" />
                  <text className="vsm-family-label" textAnchor="middle" y="4">{labelText}</text>
                </g>
              );
            }) : null}
            </g>
          </g>
        </g>
      </svg>
      <div className="vsm-hint">滚轮缩放 · 拖空白平移整张图 · 拖单词/中心词调整位置 · 点击相连单词切换中心</div>
      </div>
    </div>
  );
}

const BRANCH_META = [
  { type: "kin", label: "同根词" },
  { type: "variant", label: "可替换" },
  { type: "phrase", label: "短语" },
  { type: "confusable", label: "易混" },
];

// C 阶段：核验状态中文标签（built 已入库 / derived 待核验 / pending 待建 / verified 已核验）
const VERIFY_LABELS = { built: "已入库", derived: "待核验", pending: "待建", verified: "已核验" };
const verifyLabel = (value) => VERIFY_LABELS[value] || "";

function posGroupLabel(pos) {
  const map = { "a.": "adj.", "adj.": "adj.", "ad.": "adv.", "adv.": "adv.", "n.": "n.", "v.": "v.", "vt.": "v.", "vi.": "v." };
  const p = String(pos || "").toLowerCase();
  return map[p] || "";
}

// 单词连接的稳定标识：类型 + 归一化词形，供星图/笔记栏共享「隐藏」状态
function itemKey(type, text) {
  return `${type}::${String(text || "").toLowerCase().trim()}`;
}

// 把词性归一到 v / n / adj / adv 等粗类，用于英英义项与中文义项「同桶」近似配对
function normSensePos(pos) {
  const p = String(pos || "").toLowerCase().replace(/[.\s]/g, "");
  if (p === "a" || p.startsWith("adj")) return "adj";
  if (p === "ad" || p.startsWith("adv")) return "adv";
  if (p.startsWith("vt") || p.startsWith("vi") || p.startsWith("v")) return "v";
  if (p.startsWith("n")) return "n";
  if (p.startsWith("prep")) return "prep";
  if (p.startsWith("conj")) return "conj";
  return p;
}

// 取中文里的汉字集合，用来衡量「替换词中文」与「义项中文」的语义重合度
function cjkSet(text) {
  return new Set(String(text || "").match(/[\u4e00-\u9fa5]/g) || []);
}
function cjkOverlap(a, b) {
  const A = cjkSet(a);
  const B = cjkSet(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const ch of A) if (B.has(ch)) n += 1;
  return n;
}

// 英文释义内容词集合（中文对不上时按英文语义兜底归类，把「其它近义」也并入最接近的义项）
const EN_STOPWORDS = new Set(["this", "that", "with", "from", "have", "has", "had", "been", "being", "very", "when", "what", "which", "whose", "their", "there", "would", "could", "should", "about", "some", "such", "than", "then", "into", "only", "also", "just", "more", "most", "much", "many", "your", "yours", "they", "them", "these", "those", "will", "shall"]);
function enWords(text) {
  const out = new Set();
  for (const word of String(text || "").toLowerCase().match(/[a-z]{3,}/g) || []) {
    if (!EN_STOPWORDS.has(word)) out.add(word);
  }
  return out;
}
function enOverlap(a, b) {
  const A = enWords(a);
  const B = enWords(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  A.forEach((word) => { if (B.has(word)) n += 1; });
  return n;
}

/**
 * 「可替换表达」按主词义项重组：
 * rootSense = { definitionItems:[{pos,en}], translations:[中文串], translation:兜底中文 }
 * variantItems = [{ text, gloss, pos, cardId, ... }]
 * 返回 [{ pos, en, zh, words:[item...], other? }]
 * 说明：英文义项（在线词典）与中文义项（本地/在线中文）按同词性顺序近似配对，并非逐条精确对齐。
 */
function buildSenseGroups(rootSense, variantItems, enDefMap) {
  const items = Array.isArray(variantItems) ? variantItems : [];
  // 优先用剑桥英汉双解的成对义项（英文为主 + 中文，二者都已校验存在）直接建组，
  // 这样每条义项的英文与中文天然对应，不再靠「英中按顺序硬配」。
  const paired = (Array.isArray(rootSense?.senses) ? rootSense.senses : [])
    .filter((item) => item && item.en && item.zh)
    .map((item) => ({ pos: String(item.pos || ""), en: String(item.en), zh: String(item.zh), words: [] }));
  if (paired.length) {
    for (const item of items) {
      const gloss = String(item.gloss || "");
      const enDef = enDefMap ? (enDefMap[String(item.text || "").toLowerCase()] || "") : "";
      let best = 0;
      let bestScore = -1;
      paired.forEach((group, index) => {
        // 中文重合优先（权重 ×3），中文对不上时用该词英文释义与义项英文的语义重合兜底
        const score = cjkOverlap(gloss, group.zh) * 3 + enOverlap(enDef, group.en);
        if (score > bestScore) { bestScore = score; best = index; }
      });
      // 全部并入已有义项：都不匹配时归到第一条（通常是最常用义项），不再单列「其它近义」
      paired[best].words.push(item);
    }
    return paired;
  }
  // 没有成对义项（多为词组，或剑桥英汉双解未收录的词）：按替换词自身中文释义做义群兜底分组，
  // 让「可替换表达」仍能按意思分成几个小簇，而不是一股脑塞进「其它近义」。
  if (!items.length) return [];
  const cjkSet = (text) => new Set((String(text || "").match(/[\u4e00-\u9fa5]/g) || []));
  const overlap = (a, b) => {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    a.forEach((ch) => { if (b.has(ch)) inter += 1; });
    return inter / (a.size + b.size - inter);
  };
  const firstMeaning = (gloss) => {
    const text = String(gloss || "").replace(/^[a-zA-Z.\s]+/, "");
    const seg = text.split(/[，,；;、/]/)[0].trim();
    return seg.length > 8 ? seg.slice(0, 8) : seg;
  };
  const groups = [];
  for (const item of items) {
    const set = cjkSet(item.gloss);
    let placed = null;
    if (!set.size) placed = groups.find((group) => !group.set.size && group.zh === "近义");
    else placed = groups.find((group) => group.set.size && overlap(set, group.set) >= 0.34);
    if (!placed) {
      placed = { pos: String(item.pos || ""), en: "", zh: set.size ? (firstMeaning(item.gloss) || "近义") : "近义", words: [], set };
      groups.push(placed);
    }
    placed.words.push(item);
    if (set.size > placed.set.size) placed.set = set;
  }
  return groups.map((group) => ({ pos: group.pos, en: group.en, zh: group.zh, words: group.words, other: !group.en }));
}

function RelationDrawer({ cardId, onClose }) {
  // rawTree 里带 __id 标记它属于哪个中心词；真正渲染用的 tree 只在本词的数据就绪时才有值，
  // 避免切换中心词时「先闪一下上一个词的旧图，再跳到现在这个词」。
  const [rawTree, setRawTree] = useState(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [enriching, setEnriching] = useState(false);
  const [promoting, setPromoting] = useState("");
  const [open, setOpen] = useState({ kin: true, variant: true, phrase: true, confusable: true });
  const [visible, setVisible] = useState(() => {
    const base = { kin: true, variant: true, phrase: true, confusable: true };
    try {
      const raw = localStorage.getItem(STAR_VISIBLE_KEY);
      const saved = raw ? JSON.parse(raw) : null;
      return saved && typeof saved === "object" ? { ...base, ...saved } : base;
    } catch { return base; }
  });
  const [phonMap, setPhonMap] = useState({});
  const [glossMap, setGlossMap] = useState({});
  const [enDefMap, setEnDefMap] = useState({});
  // 音标/中文/英英释义/中心词义项 是否已对「当前这棵树」全部就绪：就绪前不画星图，避免先画旧布局再跳新布局
  const [metaLoading, setMetaLoading] = useState(false);
  // 中心词本体的多义项英文释义 + 中文义项，用于「可替换表达」按义项归类
  const [rootSense, setRootSense] = useState(null);
  // 中心词的「短语搭配」（来自内置词典缓存）：当卡片里没有多词短语卡时，用它补「短语搭配」分支，避免显示「暂无」
  const [rootCollocations, setRootCollocations] = useState([]);
  const [leaf, setLeaf] = useState("");
  // 右侧单词栏默认收起（星图铺满），点右缘手柄像抽屉一样抽拉展开
  const [notesOpen, setNotesOpen] = useState(false);
  // 英英释义：离线词库无此字段，改为「按需 AI 生成 + 本地缓存」
  const EN_DEF_KEY = "studystudio.wordEnDef.v1";
  const [defs, setDefs] = useState(() => { try { return JSON.parse(localStorage.getItem(EN_DEF_KEY) || "{}") || {}; } catch { return {}; } });
  const [defLoading, setDefLoading] = useState("");
  const defsRef = useRef(defs);
  useEffect(() => { defsRef.current = defs; }, [defs]);
  const defInflight = useRef(new Set());
  const ensureEnDef = useCallback(async (word) => {
    const w = String(word || "").toLowerCase().trim();
    if (!w || defsRef.current[w] || defInflight.current.has(w)) return;
    const ai = window.openexam?.ai;
    if (!ai?.chat) return;
    defInflight.current.add(w);
    setDefLoading((prev) => prev || w);
    try {
      const messages = [
        { role: "system", content: "You are an English learner's dictionary. Reply with ONE concise English definition (max 18 words) for the most common sense of the given word. Output only the definition, no examples, no Chinese." },
        { role: "user", content: `word: ${word}` },
      ];
      const res = await ai.chat(getAISettings(), messages);
      const raw = typeof res === "string" ? res : (res?.content || res?.text || res?.message || res?.data?.content || "");
      const clean = String(raw).trim().split(/\n/).map((line) => line.trim()).filter(Boolean).pop() || "";
      const def = clean.replace(/^["'“”]+|["'“”]+$/g, "").slice(0, 180);
      if (def) {
        const next = { ...defsRef.current, [w]: def };
        setDefs(next);
        try { localStorage.setItem(EN_DEF_KEY, JSON.stringify(next)); } catch { /* 忽略 */ }
      }
    } catch { /* AI 不可用时静默忽略 */ } finally {
      defInflight.current.delete(w);
      setDefLoading("");
    }
  }, []);
  // 展开「可替换」分支时，自动为可见替换词串行生成英英释义（按需 + 缓存）
  useEffect(() => {
    // 英英释义改由在线词典随 wordInfo 批量返回（enDefMap），这里不再用 AI 生成
  }, []);
  // 星图里点「相连的别的单词」时切换当前中心词：不关闭抽屉，直接重载该词的记忆树并重设星图中心
  const [activeId, setActiveId] = useState(cardId);
  // 中心词切换历史栈：点了别的单词后可「返回上一词」逐步退回，避免「变不回去」
  const [history, setHistory] = useState([]);
  useEffect(() => { setActiveId(cardId); setHistory([]); }, [cardId]);
  // 只在「当前中心词的数据已就绪」时才对外暴露 tree；切换到新词的那一刻旧 tree 立即失效，
  // 于是星图会先显示「正在生成」而不是上一个词的旧图，等新数据到达后一次性渲染出来，不再闪跳。
  const tree = rawTree && rawTree.__id === activeId ? rawTree : null;
  // 地图/列表统一渲染树：把内置词典的「短语搭配」并入 phrase 分支。
  // 这样短语和其它分支一样画节点+连线、右侧用统一词条样式（不再单独造一套 UI）。
  const renderTree = useMemo(() => {
    if (!tree) return null;
    if (!rootCollocations.length) return tree;
    const normKey = (s) => String(s || "").trim().toLowerCase();
    const branches = Array.isArray(tree.branches) ? tree.branches : [];
    const phraseBranch = branches.find((b) => b.type === "phrase");
    const seen = new Set((phraseBranch?.items || []).map((it) => normKey(it.text)));
    const extra = [];
    for (const c of rootCollocations) {
      const en = typeof c === "string" ? c : (c.phrase || c.en || "");
      const zh = typeof c === "string" ? "" : (c.zh || "");
      const t = String(en || "").trim();
      if (!t) continue;
      const k = normKey(t);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      extra.push({ text: t, gloss: zh, kind: "phrase", pos: "", state: 0, cardId: "", isExtension: false });
    }
    if (!extra.length) return tree;
    const mergedPhrase = {
      type: "phrase",
      label: (phraseBranch && phraseBranch.label) || "短语搭配",
      items: [...(phraseBranch?.items || []), ...extra],
    };
    const nextBranches = phraseBranch
      ? branches.map((b) => (b.type === "phrase" ? mergedPhrase : b))
      : [...branches, mergedPhrase];
    return { ...tree, branches: nextBranches };
  }, [tree, rootCollocations]);
  // 切换中心词后、新数据回来前，rawTree 仍是旧词 → 视作「加载中」，避免闪出空态文案
  const treeLoading = loading || (rawTree != null && rawTree.__id !== activeId);

  // 右键隐藏的「单词连接」：按中心词分别记忆并持久化到 localStorage
  const HIDDEN_KEY = "studystudio.vocabHidden.v1";
  const [hiddenMap, setHiddenMap] = useState(() => { try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) || "{}") || {}; } catch { return {}; } });
  const hidden = hiddenMap[activeId] || {};
  const toggleHidden = useCallback((key) => {
    if (!key) return;
    setHiddenMap((prev) => {
      const forCard = { ...(prev[activeId] || {}) };
      if (forCard[key]) delete forCard[key]; else forCard[key] = true;
      const next = { ...prev, [activeId]: forCard };
      try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(next)); } catch { /* 忽略 */ }
      return next;
    });
  }, [activeId]);

  // 点星图里的其它单词 → 记下当前词再切换中心；「返回上一词」则从栈里弹回
  const handleNavigate = useCallback((id) => {
    if (!id || id === activeId) return;
    setHistory((prev) => [...prev, activeId]);
    setActiveId(id);
  }, [activeId]);
  const goBack = useCallback(() => {
    if (history.length === 0) return;
    const prevId = history[history.length - 1];
    setHistory(history.slice(0, -1));
    setActiveId(prevId);
  }, [history]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setMessage("");
    api()?.tree?.get?.({ cardId: activeId }).then((response) => {
      if (!alive) return;
      if (response?.ok) { setMetaLoading(true); setRawTree({ ...response.tree, __id: activeId }); }
      else setMessage(response?.message || response?.code || "无法生成记忆树");
    }).catch((err) => { if (alive) setMessage(err?.message || "无法生成记忆树"); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [activeId]);

  useEffect(() => { setLeaf(""); }, [activeId]);

  // 记忆树：打开时朗读中心词本体；切到别的单词时朗读那个新词（尊重全局音效开关）
  useEffect(() => {
    if (!tree || !tree.root?.text) return undefined;
    let muted = false;
    try { muted = window.localStorage.getItem("openexam:view:sound") === "0"; } catch { muted = false; }
    if (muted) return undefined;
    const timer = window.setTimeout(() => { speakText(tree.root.text); }, 300);
    return () => window.clearTimeout(timer);
  }, [tree]);
  // 关闭抽屉时停止仍在播放的读音
  useEffect(() => () => stopSpeaking(), []);

  // 批量取中心词与各关联词的音标 / 中文 / 英英释义（本地词典 + 在线词典），并同时取中心词义项。
  // 全部就绪后才放行绘制，避免「先画无释义的旧布局，再跳到带释义的新布局」的闪烁。
  useEffect(() => {
    if (!tree) {
      setPhonMap({}); setGlossMap({}); setEnDefMap({}); setRootSense(null); setRootCollocations([]); setMetaLoading(false);
      return undefined;
    }
    const paperApi = api()?.paper?.wordInfo;
    if (!paperApi) { setMetaLoading(false); return undefined; }
    const rootWord = tree.root?.text || "";
    const variantSet = new Set(
      (tree.branches || [])
        .filter((branch) => branch.type === "variant")
        .flatMap((branch) => branch.items.map((item) => String(item.text || "").toLowerCase())),
    );
    const words = [rootWord, ...(tree.branches || []).flatMap((branch) => branch.items.map((item) => item.text))]
      .map((word) => String(word || "").trim())
      .filter(Boolean);
    const uniq = Array.from(new Set(words)).slice(0, 48);
    let cancelled = false;
    setMetaLoading(true);
    // 兜底：缓存只读、理论很快；仍给 1.5s 上限，超时先用现有数据绘制
    const watchdog = setTimeout(() => { if (!cancelled) setMetaLoading(false); }, 1500);
    const batch = Promise.all(uniq.map((word) => {
      const lower = word.toLowerCase();
      const withDef = variantSet.has(lower) || word === rootWord;
      return paperApi({ word, withDef, cacheOnly: true }).then((response) => {
        const data = response?.ok === false ? null : (response?.data ?? response);
        const def = withDef && data && Array.isArray(data.definitions) && data.definitions.length
          ? data.definitions.join("；")
          : "";
        return [lower, (data && (data.phoneticDisplay || data.phonetic)) || "", (data && data.translation) || "", def];
      }).catch(() => [lower, "", "", ""]);
    }));
    const rootP = rootWord ? paperApi({ word: rootWord, withDef: true, cacheOnly: true }).catch(() => null) : Promise.resolve(null);
    Promise.all([batch, rootP]).then(([rows, rootResp]) => {
      if (cancelled) return;
      const phon = {};
      const gloss = {};
      const enDef = {};
      rows.forEach(([key, p, g, d]) => { if (p) phon[key] = p; if (g) gloss[key] = g; if (d) enDef[key] = d; });
      setPhonMap(phon);
      setGlossMap(gloss);
      setEnDefMap(enDef);
      const data = rootResp?.ok === false ? null : (rootResp?.data ?? rootResp);
      setRootCollocations(data && Array.isArray(data.collocations) ? data.collocations : []);
      setRootSense(data ? {
        senses: Array.isArray(data.senses) ? data.senses : [],
        definitionItems: Array.isArray(data.definitionItems) ? data.definitionItems : [],
        translations: Array.isArray(data.translations) ? data.translations : [],
        translation: data.translation || "",
      } : null);
      clearTimeout(watchdog);
      setMetaLoading(false);
    });
    return () => { cancelled = true; clearTimeout(watchdog); };
  }, [tree]);

  const toggleBranch = (type) => setOpen((prev) => ({ ...prev, [type]: !prev[type] }));
  const toggleType = (type) => setVisible((prev) => {
    const next = { ...prev, [type]: !prev[type] };
    try { localStorage.setItem(STAR_VISIBLE_KEY, JSON.stringify(next)); } catch { /* 忽略 */ }
    return next;
  });

  // AI 补充：同根词 / 易混词，写进同一词库并标为拓展词
  const enrich = async () => {
    if (!api()?.tree?.enrich) return;
    setEnriching(true);
    setMessage("");
    try {
      const response = await api().tree.enrich({ cardId: activeId });
      if (response?.tree) { setMetaLoading(true); setRawTree({ ...response.tree, __id: activeId }); }
      if (response?.reason === "no_key") setMessage("尚未配置 AI，无法补充同根词与易混词");
      else if (response?.reused) setMessage("这词的拓展词已经补过了；如需重补，先删掉旧的拓展词");
      else if (response?.inserted) setMessage(`已补 ${response.kin || 0} 个同根词、${response.confusable || 0} 个易混词，标记为拓展词`);
      else setMessage("AI 没有给出可用的补充词");
    } catch (err) {
      setMessage(err?.message || "补充失败");
    } finally {
      setEnriching(false);
    }
  };

  const promote = async (item) => {
    if (!item?.cardId || !api()?.card?.promote) return;
    setPromoting(item.cardId);
    setMessage("");
    try {
      const response = await api().card.promote({ cardId: item.cardId });
      if (response?.ok === false) setMessage(response.message || "加入学习失败");
      else setMessage(`「${item.text}」已加入学习队列`);
    } catch (err) {
      setMessage(err?.message || "加入学习失败");
    } finally {
      setPromoting("");
    }
  };

  const openLeaf = tree?.branches
    ?.flatMap((branch) => branch.items.map((item, index) => ({ key: `${branch.type}-${index}`, item })))
    .find((entry) => entry.key === leaf) || null;

  const totalItems = tree?.branches?.reduce((sum, branch) => sum + branch.items.length, 0) || 0;

  // 各关系分支的节点数（顶部图例统计用）
  const counts = useMemo(() => {
    const result = { kin: 0, variant: 0, phrase: 0, confusable: 0 };
    for (const branch of renderTree?.branches || []) {
      if (result[branch.type] !== undefined) result[branch.type] += branch.items.length;
    }
    return result;
  }, [renderTree]);

  return (
    <div className="tr-drawer-mask" onClick={onClose}>
      <aside className="tr-drawer tr-drawer-wide" onClick={(event) => event.stopPropagation()}>
        <HoverTipHost />
        <div className="tr-drawer-head">
          <strong>记忆树</strong>
          {tree?.root?.text ? <span className="tr-drawer-crumb">中心 · {tree.root.text}</span> : null}
          <span className="tr-spacer" />
          <button
            type="button"
            className="tr-btn"
            onClick={enrich}
            disabled={enriching || !activeId}
            title="用 AI 补同根词与易混词，补出来的词会写进同一词库并标记为拓展词"
          >
            {enriching ? "补充中…" : "AI 补充"}
          </button>
          <button type="button" className="tr-btn" onClick={onClose}>关闭</button>
        </div>

        {/* 顶部：关系图例开关（按类型显隐星图）+ 节点数统计 + 深浅主题切换 */}
        <div className="tr-graph-toolbar">
          <div className="tr-legend-toggles">
            {BRANCH_META.map((meta) => (
              <button
                key={meta.type}
                type="button"
                className={`tr-leg is-${meta.type}${visible[meta.type] ? " is-on" : " is-off"}`}
                onClick={() => toggleType(meta.type)}
                title={`${visible[meta.type] ? "隐藏" : "显示"}「${meta.label}」`}
              >
                <i className="tr-leg-dot" />
                <span>{meta.label}</span>
                <b>{counts[meta.type] || 0}</b>
              </button>
            ))}
          </div>
          {history.length ? (
            <button
              type="button"
              className="tr-graph-back"
              onClick={goBack}
              title={`返回上一个中心词（还可后退 ${history.length} 步）`}
            >
              <Icon name="chevron-left" size={13} />
              <span>返回上一词</span>
            </button>
          ) : null}
          <span className="tr-spacer" />
          <span className="tr-graph-count">共 {totalItems} 个关联词</span>
        </div>

        <div className="tr-drawer-split">
          {/* 左：关系星图（可缩放 / 拖动 / 点击切换中心）——右侧单词栏可抽拉，展开时星图自动让出宽度并重排 */}
          <div className={`tr-graph-col${notesOpen ? " is-notes-open" : ""}`}>
            {tree && !metaLoading ? (
              <VocabStarMap tree={renderTree} activeCardId={activeId} onNavigate={handleNavigate} visibleTypes={visible} phonMap={phonMap} glossMap={glossMap} hidden={hidden} onToggleHidden={toggleHidden} rootSense={rootSense} enDefMap={enDefMap} notesOpen={notesOpen} />
            ) : (
              <div className="vsm vsm-empty">{(treeLoading || metaLoading || tree) ? "正在生成思维导图…" : "暂无可视化数据"}</div>
            )}
          </div>

          {/* 抽拉手柄：贴右缘，点击展开 / 收起单词栏 */}
          <button
            type="button"
            className={`tr-notes-tab${notesOpen ? " is-open" : ""}`}
            onClick={() => setNotesOpen((value) => !value)}
            title={notesOpen ? "收起单词栏" : "展开单词栏"}
            aria-expanded={notesOpen}
          >
            <Icon name={notesOpen ? "chevron-right" : "chevron-left"} size={15} />
            <span>{notesOpen ? "收起" : "单词栏"}</span>
          </button>

          {/* 右：单词笔记（音标 / 词性 / 核心释义 / 例句 + 记忆树分枝）——抽拉式抽屉，覆盖在星图之上 */}
          <div className={`tr-notes-col${notesOpen ? " is-open" : ""}`}>
            {message ? <div className="tr-tip">{message}</div> : null}
            {treeLoading ? <div className="tr-tip">正在整理记忆树…</div> : null}
            {!treeLoading && tree && totalItems === 0 ? (
              <div className="tr-tip">
                这个词在词库里还没有可归并的同根词与易混词。点右上角「AI 补充」，
                补出来的词会写进同一词库并标为拓展词，默认不进复习队列。
              </div>
            ) : null}
            {tree ? (
              <>
                <div className="tr-note-head">
                  <div className="tr-note-word">{tree.root.text}</div>
                  <div className="tr-note-meta">
                    {tree.root.pos ? <span className="tr-note-pos">{tree.root.pos}</span> : null}
                    {tree.root.tag ? <span className="tr-note-tag">{tree.root.tag}</span> : null}
                  </div>
                  <div className="tr-note-phon">
                    {phonMap[tree.root.text.toLowerCase()] ? (
                      <span className="tr-note-ipa">{phonMap[tree.root.text.toLowerCase()]}</span>
                    ) : (
                      <span className="tr-note-ipa is-empty">音标待补充</span>
                    )}
                    <button type="button" className="tr-note-speak" onClick={() => speakText(tree.root.text)} title="朗读"><Icon name="volume" size={15} /></button>
                  </div>
                  {tree.root.hintZh ? <div className="tr-note-zh">{tree.root.hintZh}</div> : null}
                  {tree.root.exampleEn ? <p className="tr-note-example">{tree.root.exampleEn}</p> : null}
                  {Array.isArray(tree.root.senses) && tree.root.senses.length ? (
                    <div className="tr-senses">
                      <div className="tr-senses-title">义项 <span>· 逐项溯源 / 核验</span></div>
                      <ul className="tr-senses-list">
                        {tree.root.senses
                          .filter((sense) => String(sense.sense_zh || "").replace(/^[A-Za-z]+\.\s*/, "").replace(/[—\-·,，。；;、\s]/g, "").length >= 2)
                          .map((sense, index) => (
                          <li key={sense.id || index} className="tr-sense">
                            {sense.pos ? <span className="tr-sense-pos">{sense.pos}</span> : null}
                            <span className="tr-sense-zh">{sense.sense_zh || "—"}</span>
                            {sense.sourceLabel ? <span className="tr-sense-src">{sense.sourceLabel}</span> : null}
                            <span className={`tr-sense-verify is-${sense.verify_status || "built"}`}>{verifyLabel(sense.verify_status) || "已入库"}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>

                {tree.formula?.parts?.length ? (
                  <div className="mt-formula">
                    <span className="mt-formula-label">词根词缀</span>
                    {tree.formula.parts.map((part, index) => (
                      <React.Fragment key={index}>
                        {index > 0 ? <span className="mt-formula-plus">+</span> : null}
                        <span className={`mt-formula-chip is-${part.role}`}>
                          <b>{part.text}</b>
                          <i>{part.meaning}</i>
                        </span>
                      </React.Fragment>
                    ))}
                    <span className="mt-formula-arrow">→</span>
                    <span className="mt-formula-result">{tree.formula.result}</span>
                  </div>
                ) : tree.blocks?.length ? (
                  <div className="mt-formula">
                    <span className="mt-formula-label">词块拆分</span>
                    {tree.blocks.map((block, index) => (
                      <React.Fragment key={index}>
                        {index > 0 ? <span className="mt-formula-plus">+</span> : null}
                        <span className="mt-formula-chip"><b>{block}</b></span>
                      </React.Fragment>
                    ))}
                  </div>
                ) : null}

                {Array.isArray(tree.inflections) && tree.inflections.length ? (
                  <div className="mt-forms">
                    <div className="mt-forms-title">词形变化 <span>· 复数 / 三单 / 过去式 / 现在分词</span></div>
                    <ul className="mt-forms-list">
                      {tree.inflections.map((inf, index) => (
                        <li key={`${inf.text}-${index}`} className="mt-form-item">
                          <span className="mt-form-word">{inf.text}</span>
                          {inf.form ? <span className="mt-form-tag">{inf.form}</span> : null}
                          {inf.gloss ? <span className="mt-form-gloss">{inf.gloss}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <ul className="mt-tree">
                  {(renderTree || tree).branches.map((branch) => (
                    <li key={branch.type} className="mt-branch">
                      <button
                        type="button"
                        className={`mt-branch-head ${open[branch.type] ? "is-open" : ""}`}
                        onClick={() => toggleBranch(branch.type)}
                      >
                        <Icon name="chevron-right" size={12} className={`mt-caret${open[branch.type] ? " is-open" : ""}`} />
                        <span className="mt-branch-label">{branch.label}</span>
                        <span className="mt-branch-count">{branch.items.length}</span>
                      </button>
                      {open[branch.type] ? (
                        <div className="mt-leaves">
                          {branch.type === "kin" && tree.rootWord ? (
                            <div className="mt-rootword" title="同根词家族共享的词根">
                              <span className="mt-rootword-label">词根</span>
                              <span className="mt-rootword-text">{tree.rootWord.text}</span>
                            </div>
                          ) : null}
                          {branch.type === "variant" ? (() => {
                            const groups = buildSenseGroups(rootSense, branch.items, enDefMap);
                            if (!groups.length) return <div className="mt-empty">暂无</div>;
                            const hasEn = groups.some((group) => group.en);
                            return (
                              <div className="mt-senses">
                                <div className="mt-senses-title">{hasEn ? "英英释义 · 按义项归类" : "近义 · 按中文释义归类"}</div>
                                {groups.map((group, gi) => {
                                  const isOther = !group.en && !group.zh;
                                  return (
                                    <div key={`sense-${gi}`} className="mt-sense">
                                      <div className="mt-sense-def">
                                        {isOther ? (
                                          <span className="mt-sense-other">其它近义</span>
                                        ) : (
                                          <>
                                            <span className="mt-sense-num">{gi + 1}.</span>
                                            {group.pos ? <span className="mt-sense-pos">{group.pos}.</span> : null}
                                            {group.en ? <span className="mt-sense-en">{group.en}</span> : null}
                                            {group.zh ? <span className="mt-sense-zh">（{group.zh}）</span> : null}
                                          </>
                                        )}
                                      </div>
                                      <div className="mt-sense-words">
                                        <span className="mt-sense-words-label">中文相同的词或词组：</span>
                                        {group.words.length ? group.words.map((item, wi) => {
                                          const hkey = itemKey("variant", item.text);
                                          const isHiddenLeaf = Boolean(hidden[hkey]);
                                          return (
                                            <button
                                              key={`${item.text}-${wi}`}
                                              type="button"
                                              className={`mt-sense-word${isHiddenLeaf ? " is-hidden" : ""}`}
                                              onClick={() => { if (item.cardId) handleNavigate(item.cardId); else setLeaf(itemKey("variant", item.text)); }}
                                              onContextMenu={(event) => { event.preventDefault(); toggleHidden(hkey); }}
                                              title={isHiddenLeaf ? "右键恢复该词连接" : "右键隐藏该词连接"}
                                            >
                                              {item.text}
                                            </button>
                                          );
                                        }) : <span className="mt-sense-words-empty">—</span>}
                                      </div>
                                      {group.words.map((item, wi) => {
                                        const key = itemKey("variant", item.text);
                                        if (leaf !== key) return null;
                                        return (
                                          <div key={`sense-detail-${wi}`} className="mt-leaf-detail mt-sense-detail">
                                            <div className="mt-detail-word">{item.text}</div>
                                            {item.gloss ? <div className="mt-detail-hint">{item.gloss}</div> : null}
                                            {item.exampleEn ? <p className="mt-detail-example">{item.exampleEn}</p> : null}
                                            {item.note ? <p className="mt-detail-tip">辨析提示：{item.note}</p> : null}
                                            {item.isExtension && item.cardId ? (
                                              <button
                                                type="button"
                                                className="tr-btn mt-detail-promote"
                                                disabled={promoting === item.cardId}
                                                onClick={() => promote(item)}
                                              >
                                                {promoting === item.cardId ? "加入中…" : "加入学习队列"}
                                              </button>
                                            ) : null}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          })() : branch.items.length ? (() => {
                            const rows = [];
                            let prevPos = null;
                            // 取词性：优先 item.pos，缺失时从中文释义开头的「n./a./adv.」前缀兜底，避免无词性的词乱飘
                            const effPosLabel = (it) => {
                              const direct = posGroupLabel(it.pos);
                              if (direct) return direct;
                              const m = String(it.gloss || "").match(/^\s*([a-zA-Z]{1,4}\.)/);
                              return (m && posGroupLabel(m[1])) || "其他";
                            };
                            // 同根词按词性归并排序，保证同词性连续、每组一个小标题；「其他」排最后
                            const ordered = branch.type === "kin"
                              ? [...branch.items].sort((a, b) => {
                                const ka = effPosLabel(a) === "其他" ? "zzz" : effPosLabel(a);
                                const kb = effPosLabel(b) === "其他" ? "zzz" : effPosLabel(b);
                                return ka.localeCompare(kb);
                              })
                              : branch.items;
                            ordered.forEach((item, index) => {
                              const key = `${branch.type}-${index}`;
                              const hkey = itemKey(branch.type, item.text);
                              const isHiddenLeaf = Boolean(hidden[hkey]);
                              // 可替换行内联展示：单词 — 词性.中文：英英释义 — 可替换词
                              const variantPosZh = branch.type === "variant" ? String(item.pos || "") : "";
                              const variantGloss = branch.type === "variant"
                                ? String(item.gloss || "").replace(/^\s*[a-zA-Z]{1,6}\.\s*/, "").trim()
                                : "";
                              const variantDefText = branch.type === "variant"
                                ? (enDefMap[String(item.text).toLowerCase()] || "英英释义待补充")
                                : "";
                              // 同根词按词性加小标题分组（adj. / n. / v. …），贴近词根词缀习惯
                              if (branch.type === "kin") {
                                const groupLabel = effPosLabel(item);
                                if (groupLabel && groupLabel !== prevPos) {
                                  rows.push(<div key={`grp-${branch.type}-${index}`} className="mt-leaf-group">{groupLabel}</div>);
                                  prevPos = groupLabel;
                                }
                              }
                              rows.push(
                                <button
                                  key={key}
                                  type="button"
                                  className={`mt-leaf ${leaf === key ? "is-on" : ""}${isHiddenLeaf ? " is-hidden" : ""}${branch.type === "variant" ? " is-variant-row" : ""}`}
                                  onClick={() => setLeaf(leaf === key ? "" : key)}
                                  onContextMenu={(event) => { event.preventDefault(); toggleHidden(hkey); }}
                                  onMouseEnter={(event) => hoverTipBus.show(event, { title: item.text, body: item.gloss || "" })}
                                  onMouseMove={hoverTipBus.move}
                                  onMouseLeave={hoverTipBus.hide}
                                >
                                  <MemoryDot state={item.state} />
                                  {branch.type === "variant" ? (
                                    <>
                                      <span className="mt-leaf-word">{item.text}</span>
                                      <span className="mt-leaf-variantline">{` — ${variantPosZh}${variantGloss}：${variantDefText} — 可替换词`}</span>
                                    </>
                                  ) : (
                                    <>
                                      <span className="mt-leaf-word">{item.text}</span>
                                      {item.gloss ? <span className="mt-leaf-gloss">{item.gloss}</span> : null}
                                    </>
                                  )}
                                  {item.isExtension ? <span className="mt-leaf-ext">拓展</span> : null}
                                  {item.verifyStatus && item.verifyStatus !== "built" ? (
                                    <span className={`mt-leaf-verify is-${item.verifyStatus}`}>{verifyLabel(item.verifyStatus)}</span>
                                  ) : null}
                                </button>,
                              );
                              // 详情直接贴在对应单词正下方
                              if (leaf === key) {
                                rows.push(
                                  <div key={`detail-${key}`} className="mt-leaf-detail">
                                    <div className="mt-detail-word">{item.text}</div>
                                    {item.gloss ? <div className="mt-detail-hint">{item.gloss}</div> : null}
                                    {item.exampleEn ? <p className="mt-detail-example">{item.exampleEn}</p> : null}
                                    {item.note ? <p className="mt-detail-tip">辨析提示：{item.note}</p> : null}
                                    <div className="mt-detail-meta">
                                      <span>{STATE_LABELS[Math.min(3, Math.max(0, Number(item.state) || 0))]}</span>
                                      {item.kind === "variant" ? <span>可替换表达</span> : null}
                                      {item.sourceLabel ? <span>{item.sourceLabel}</span> : null}
                                      {item.verifyStatus ? (
                                        <span className={`mt-detail-verify is-${item.verifyStatus}`}>{verifyLabel(item.verifyStatus)}</span>
                                      ) : null}
                                      {item.isExtension ? (
                                        <span className="mt-detail-ext">{item.sourceLabel || "拓展词"}</span>
                                      ) : null}
                                    </div>
                                    {item.isExtension ? (
                                      <button
                                        type="button"
                                        className="tr-btn mt-detail-promote"
                                        disabled={promoting === item.cardId}
                                        onClick={() => promote(item)}
                                      >
                                        {promoting === item.cardId ? "加入中…" : "加入学习队列"}
                                      </button>
                                    ) : null}
                                  </div>,
                                );
                              }
                            });
                            return rows;
                          })() : <div className="mt-empty">暂无</div>}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>

                <div className="mt-foot">同根词按词族归并；易混词按形近不同族判定，或由 AI 标注近义 / 用法辨析并附区分提示；带「拓展」标记的是自动归档的拓展词（默认不进学习队列，可点开「加入学习队列」）。</div>
              </>
            ) : null}
          </div>
        </div>
      </aside>
    </div>
  );
}

function TemplateDrawer({ decks = [], onClose }) {
  const [templates, setTemplates] = useState([]);
  const [deckId, setDeckId] = useState("");
  const [preview, setPreview] = useState(null);
  const [applyId, setApplyId] = useState("");
  const [message, setMessage] = useState("");

  const load = async () => {
    try {
      const list = await api().template.list({ deckId });
      setTemplates(Array.isArray(list) ? list : []);
    } catch (err) { setMessage(err?.message || "读取模板失败"); }
  };

  useEffect(() => { load(); }, [deckId]);

  const doPreview = async (template) => {
    setMessage("");
    try {
      const response = await api().template.preview({ templateId: template.id, scope: deckId ? "deck" : "filter", deckId, filter: {} });
      if (response?.ok) setPreview({ ...response.preview, applyToken: response.applyToken, name: template.name });
      else setMessage(response?.message || response?.code || "预览失败");
    } catch (err) { setMessage(err?.message || "预览失败"); }
  };

  const doApply = async () => {
    if (!preview) return;
    try {
      const response = await api().template.apply({
        applyToken: preview.applyToken,
        confirm: true,
        confirmText: preview.templateName,
        scope: deckId ? "deck" : "filter",
      });
      if (response?.ok) { setApplyId(response.applyId || ""); setMessage(`已套用到 ${response.affected} 张卡`); }
      else setMessage(response?.message || response?.code || "套用失败");
    } catch (err) { setMessage(err?.message || "套用失败"); }
  };

  const doRollback = async () => {
    if (!applyId) return;
    try {
      const response = await api().template.rollback({ applyId, confirm: true });
      if (response?.ok) { setMessage(`已回滚 ${response.restored} 张卡`); setApplyId(""); setPreview(null); }
      else setMessage(response?.message || response?.code || "回滚失败");
    } catch (err) { setMessage(err?.message || "回滚失败"); }
  };

  return (
    <div className="tr-drawer-mask" onClick={onClose}>
      <aside className="tr-drawer" onClick={(event) => event.stopPropagation()}>
        <div className="tr-drawer-head">
          <strong>卡片模板</strong>
          <span className="tr-spacer" />
          <button type="button" className="tr-btn" onClick={onClose}>关闭</button>
        </div>
        <div className="tr-drawer-body">
          <select value={deckId} onChange={(event) => setDeckId(event.target.value)}>
            <option value="">全部词库</option>
            {decks.map((deck) => <option key={deck.id} value={deck.id}>{deck.name}</option>)}
          </select>

          <ul className="tr-template-list">
            {templates.map((template) => (
              <li key={template.id}>
                <div>
                  <strong>{template.name}</strong>
                  {template.isBuiltin ? <span className="tr-pill">内置</span> : null}
                  <span className="tr-tip">v{template.version}</span>
                </div>
                <div className="tr-tip">
                  题型：{Object.entries(template.questionTypes).filter(([, on]) => on).map(([key]) => TEMPLATE_TYPE_LABELS[key] || key).join(" / ") || "无"}
                </div>
                <button type="button" className="tr-btn" onClick={() => doPreview(template)}>预览套用</button>
              </li>
            ))}
          </ul>

          {preview ? (
            <div className="tr-side-card">
              <div className="tr-side-label">套用预览</div>
              <div className="tr-side-text">
                模板 {preview.templateName} v{preview.templateVersion} · 影响 {preview.affected} 张卡
              </div>
              <div className="tr-tip">附注不覆盖；每卡保存快照；7 天内可回滚</div>
              <div className="tr-actions">
                <button type="button" className="tr-btn tr-btn-primary" onClick={doApply}>确认套用</button>
                {applyId ? <button type="button" className="tr-btn" onClick={doRollback}>回滚本次套用</button> : null}
              </div>
            </div>
          ) : null}

          {message ? <div className="tr-tip">{message}</div> : null}
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------ 管理 ------------------------------ */

/**
 * 词库列表的一行。单独抽成 memo 组件：切分类 / 收藏 / 分类计数刷新时，
 * 只有真正变化的那一行会重渲染，而不是整页 120 行一起重算。
 */
const LibraryCardRow = React.memo(function LibraryCardRow({
  card, onOpen, onRemove, onToggleStar, onChangeCategory, onFixed,
  selectMode = false, selected = false, onToggleSelect,
}) {
  return (
    <article
      className={`tr-card-item${selectMode && selected ? " is-selected" : ""}`}
      onClick={() => (selectMode ? onToggleSelect?.(card.id) : onOpen(card.id))}
      onContextMenu={(event) => { event.preventDefault(); onRemove(card); }}
    >
      {selectMode ? (
        <input
          type="checkbox"
          className="tr-select-box"
          checked={selected}
          onChange={() => onToggleSelect?.(card.id)}
          onClick={(event) => event.stopPropagation()}
          aria-label="选择此卡片"
        />
      ) : null}
      <div className="tr-card-main">
        <div className="tr-card-focus">
          {card.focus_en ? displayFocus(card.display_en || card.focus_en) : <span className="tr-legacy-tag">旧整句卡（未转换）</span>}
          {card.is_extension ? (
            <span className="tr-ext-tag" title="AI 补充的拓展词：默认不进复习队列，可在记忆树里「加入学习」">拓展</span>
          ) : null}
          <CardAiFix card={card} onFixed={onFixed} />
        </div>
        <div className="tr-card-hint">{condenseHint(card.hint_zh || card.prompt_zh || card.trigger_zh) || "—"}</div>
      </div>
      <div className="tr-card-side" onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          className={`tw-star-sm ${card.starred ? "is-on" : ""}`}
          onClick={() => onToggleStar(card)}
          title={card.starred ? "取消收藏（移出积累本）" : "加入积累本"}
          aria-pressed={Boolean(card.starred)}
        >
          {card.starred ? <Icon name="star-filled" size={14} /> : <Icon name="star" size={14} />}
        </button>
        <select
          className={`tr-cat-select tr-cat-${card.primary_category || "new"}`}
          value={card.primary_category || "new"}
          onChange={(event) => onChangeCategory(card.id, event.target.value)}
          aria-label="修改卡片分类"
          title="修改卡片分类"
        >
          <CategoryOptions />
        </select>
        {cardKindLabel(card) !== "单词" ? <span className="tr-pill">{cardKindLabel(card)}</span> : null}
        {card.tag ? <span className="tr-pill">{card.tag}</span> : null}
        {Number(card.state) !== 0 ? <span className={`tr-state tr-state-${card.state}`}>{stateLabel(card.state)}</span> : null}
      </div>
    </article>
  );
});

function LibraryPane({ decks, tags, onChanged, starredCount = 0, onToggleStar, importOpen = false, onImportOpenChange = null }) {
  const [selectedDeck, setSelectedDeck] = useState("");
  const [filters, setFilters] = useState({ tag: "", category: "" });
  const [keyword, setKeyword] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [extensions, setExtensions] = useState("");
  const [deckTags, setDeckTags] = useState([]);
  const [drawer, setDrawer] = useState(false);
  const [relationCard, setRelationCard] = useState("");
  const [cards, setCards] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [categoryStats, setCategoryStats] = useState(null);
  // W4-C 批量选择：勾选当前页卡片，做批量加星/标熟/分类/删除
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const toggleSelectMode = (on) => { setSelectMode(on); if (!on) setSelectedIds(new Set()); };
  const toggleSelect = (id) => setSelectedIds((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const selectAllLoaded = () => setSelectedIds(new Set(cards.map((card) => card.id)));
  const clearSelection = () => setSelectedIds(new Set());
  // 「回到顶部」：词库动辄上千词，滚很久想回顶部时一键回去
  const listRef = useRef(null);
  const [showBackTop, setShowBackTop] = useState(false);
  useEffect(() => {
    const scroller = listRef.current?.closest(".tw-stage-body") || document.scrollingElement;
    if (!scroller) return undefined;
    const onScroll = () => setShowBackTop(scroller.scrollTop > 480);
    onScroll();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [selectedDeck, cards.length]);
  const backToTop = () => {
    const scroller = listRef.current?.closest(".tw-stage-body") || document.scrollingElement;
    scroller?.scrollTo({ top: 0, behavior: "smooth" });
  };

  // W4-C 批量操作：逐条执行，单条失败不阻断，最后刷新并给一条汇总 Toast
  const batchApply = async (label, fn) => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    let ok = 0;
    for (const id of ids) { try { await fn(id); ok += 1; } catch { /* 单条失败忽略 */ } }
    clearSelection();
    await load(0, false);
    onChanged?.();
    toastBus.success(`${label}：${ok} / ${ids.length} 张`);
  };
  const batchStar = () => batchApply("已加星", (id) => api().setStar({ cardId: id, starred: true }));
  const batchMastered = () => batchApply("已标熟", (id) => api().setMastered({ cardId: id, mastered: true }));
  const batchCategory = (cat) => batchApply(`已改为「${CATEGORY_META[cat]?.label || cat}」`, (id) => api().setCategory({ cardId: id, primary: cat }));
  const batchDelete = () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    if (!window.confirm?.(`确定删除选中的 ${ids.length} 张卡片？该操作不可撤销。`)) return;
    batchApply("已删除", (id) => api().deleteCard({ cardId: id }));
  };

  // W8-M3 AI 批量整理：只读拿建议 → 预览逐项确认 → 走现有写通道落库（setCategory / updateCard）
  const [aiBatch, setAiBatch] = useState(null); // { drafts: { id: { accept, category, hintZh, ... } } }
  const batchTask = useAiTask(async ({ requestId, settings }) => {
    const selectedCards = cards.filter((card) => selectedIds.has(card.id));
    if (!selectedCards.length) return { ok: false, code: "E-BATCH-EMPTY", message: "请先选择要整理的卡片" };
    const payload = selectedCards.slice(0, 30).map((card) => ({
      id: card.id,
      focus: card.focus_en || card.headline || "",
      hintZh: card.hint_zh || card.prompt_zh || "",
      example: card.answer_en || card.example_en || "",
      tag: card.tag || "",
      category: card.primary_category || "",
    }));
    const raw = await api().aiBatchAnalyze({ cards: payload, requestId, settings });
    const data = raw?.data ?? raw;
    if (data?.ok === false) return data;
    const byId = new Map(selectedCards.map((card) => [card.id, card]));
    const drafts = {};
    for (const item of (data.items || [])) {
      const card = byId.get(item.id) || {};
      drafts[item.id] = {
        accept: true,
        category: item.category,
        hintZh: item.hintZh || "",
        focus: card.focus_en || card.headline || item.id,
        currentCategory: card.primary_category || "",
        currentHint: card.hint_zh || card.prompt_zh || "",
        reason: item.reason || "",
      };
    }
    if (!Object.keys(drafts).length) return { ok: false, code: "E-BATCH-EMPTY", message: "AI 没有给出可用建议" };
    setAiBatch({ drafts });
    return { ok: true };
  });
  const runAiBatch = () => { if (selectedIds.size) batchTask.run(); };
  const mutateAiDraft = (id, patch) => setAiBatch((prev) => (prev ? { ...prev, drafts: { ...prev.drafts, [id]: { ...prev.drafts[id], ...patch } } } : prev));
  const applyAiBatch = async () => {
    if (!aiBatch) return;
    const entries = Object.entries(aiBatch.drafts).filter(([, draft]) => draft.accept);
    let ok = 0;
    for (const [id, draft] of entries) {
      try {
        if (draft.hintZh) await api().updateCard({ cardId: id, category: draft.category, hintZh: draft.hintZh });
        else await api().setCategory({ cardId: id, primary: draft.category });
        ok += 1;
      } catch { /* 单条失败不阻断其余 */ }
    }
    setAiBatch(null);
    clearSelection();
    await load(0, false);
    onChanged?.();
    toastBus.success(`AI 批量整理已应用：${ok} / ${entries.length} 张`);
  };

  const PAGE_SIZE = 120;

  const isStarred = selectedDeck === "__starred";
  const currentDeck = decks.find((deck) => deck.id === selectedDeck) || null;

  // 第一栏标签：只显示「当前词库」里实际存在的标签（积累本只看已星标卡片的标签）
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (!isStarred && !selectedDeck) { setDeckTags([]); return; }
        const res = isStarred
          ? await api()?.listTags?.({ starred: true })
          : await api()?.listTags?.({ deckId: selectedDeck });
        const list = Array.isArray(res) ? res : (Array.isArray(res?.tags) ? res.tags : []);
        if (alive) setDeckTags(list);
      } catch {
        if (alive) setDeckTags(isStarred && Array.isArray(tags) ? tags : []);
      }
    })();
    return () => { alive = false; };
  }, [selectedDeck, isStarred, tags]);

  // 右键删除词库：写作词汇 / 阅读词汇 / 积累本 受保护不可删
  const PROTECTED_DECK_NAMES = useMemo(() => new Set(["写作词汇", "阅读词汇", "积累本"]), []);
  const [deckCtx, setDeckCtx] = useState(null);
  const removeDeck = useCallback(async (deck) => {
    if (!deck || !api()?.deleteDeck) return;
    if (!window.confirm?.(`删除词库「${deck.name}」及其中的卡片？该操作不可撤销。`)) return;
    try {
      const res = await api().deleteDeck({ deckId: deck.id });
      if (res && res.ok === false) { toastBus.error(res.message || "删除词库失败"); return; }
      toastBus.success(`已删除词库「${deck.name}」`);
      onChanged?.();
    } catch (error) {
      toastBus.error(error?.message || "删除词库失败");
    }
  }, [onChanged]);

  // 搜索防抖：每敲一个字就整页重查会把 1000 张卡的装饰（例句锚点、词族）全算一遍
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(keyword.trim()), 320);
    return () => clearTimeout(timer);
  }, [keyword]);

  // 分类数量：下拉里直接标出每类多少张，否则「生词 1903 / 写作 2050」看不出来
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await api()?.getCategoryStats?.();
        if (alive && res) setCategoryStats(res);
      } catch { /* 拿不到就不显示数量 */ }
    })();
    return () => { alive = false; };
  }, [selectedDeck]);

  // AI 小图标补完一张卡后只替换这一行，不整页重载（避免滚动位置丢失）
  // 补全后要用主进程回传的 after.list 覆盖 issues，否则图标还按旧缺口显示
  const patchCard = useCallback((next, after) => {
    if (!next || !next.id) return;
    const issues = after && Array.isArray(after.list) ? after.list : next.issues;
    setCards((prev) => prev.map((card) => (card.id === next.id ? { ...card, ...next, issues } : card)));
  }, []);

  useEffect(() => {
    if (selectedDeck && selectedDeck !== "__starred" && !decks.some((deck) => deck.id === selectedDeck)) setSelectedDeck("");
  }, [decks, selectedDeck]);

  const query = useMemo(
    () => ({ tag: filters.tag, category: filters.category, keyword: searchTerm, extensions }),
    [filters.tag, filters.category, searchTerm, extensions],
  );

  // 分页取：一页 120 张，翻到底再取下一页。原来一次拉 1000 张 + 逐张算例句锚点，
  // 所以「生词 → 写作词汇」每切一次都要等好几秒。
  const load = useCallback(async (offset = 0, append = false) => {
    if (!api() || !selectedDeck) {
      setCards([]);
      setTotal(0);
      return;
    }
    if (append) setLoadingMore(true);
    else setLoading(true);
    try {
      const page = await api().listCardsPage({
        ...(isStarred ? { starred: true } : { deckId: selectedDeck }),
        ...query,
        limit: PAGE_SIZE,
        offset,
      });
      const rows = Array.isArray(page?.cards) ? page.cards : [];
      setTotal(Number(page?.total) || rows.length);
      setCards((prev) => (append ? [...prev, ...rows] : rows));
    } catch {
      if (!append) { setCards([]); setTotal(0); }
    } finally {
      if (append) setLoadingMore(false);
      else setLoading(false);
    }
  }, [selectedDeck, isStarred, query]);

  useEffect(() => { load(0, false); }, [load]);

  const loadMore = () => {
    if (loadingMore || loading) return;
    if (cards.length >= total) return;
    load(cards.length, true);
  };

  const removeOne = useCallback(async (card) => {
    if (!api()?.deleteCard || !card?.id) return;
    if (!window.confirm?.(`从词库删除「${headlineOf(card)}」？该单词的卡片与例句会一并移除。`)) return;
    // 软删除：先从列表移除并给 5 秒撤销窗口，超时才真正落库删除，可被 Toast 的「撤销」拦下
    const snapshot = card;
    setCards((prev) => prev.filter((item) => item.id !== snapshot.id));
    setTotal((prev) => Math.max(0, prev - 1));
    let undone = false;
    const timer = window.setTimeout(async () => {
      if (undone) return;
      try {
        await api().deleteCard({ cardId: snapshot.id });
        onChanged?.();
      } catch {
        undone = true;
        setCards((prev) => [snapshot, ...prev]);
        setTotal((prev) => prev + 1);
        toastBus.error("删除失败，词条已恢复");
      }
    }, 5000);
    const undo = () => {
      if (undone) return;
      undone = true;
      window.clearTimeout(timer);
      setCards((prev) => [snapshot, ...prev]);
      setTotal((prev) => prev + 1);
    };
    toastBus.warn(`已删除「${headlineOf(snapshot)}」`, { actionLabel: "撤销", duration: 5000, onAction: undo });
  }, [onChanged]);

  const changeCategory = useCallback(async (cardId, primary) => {
    const prevCard = cards.find((card) => card.id === cardId);
    const prevPrimary = prevCard?.primary_category;
    await api().setCategory({ cardId, primary });
    // 只改这一行：整页重载会丢滚动位置，也是「切分类卡一下」的来源之一
    const stillMatches = !filters.category || filters.category === primary;
    setCards((prev) => (stillMatches
      ? prev.map((card) => (card.id === cardId ? { ...card, primary_category: primary, categories: [primary] } : card))
      : prev.filter((card) => card.id !== cardId)));
    if (!stillMatches) setTotal((prev) => Math.max(0, prev - 1));
    // 分类计数变了，单独刷一次（一条 GROUP BY，比整页重载便宜得多）
    try {
      const stats = await api().getCategoryStats?.();
      if (stats) setCategoryStats(stats);
    } catch { /* 计数失败不影响列表 */ }
    onChanged?.();
    if (prevPrimary && prevPrimary !== primary) {
      const label = CATEGORY_META[primary]?.label || primary;
      undoBus.push({ label: "分类切换", undo: async () => { await api().setCategory({ cardId, primary: prevPrimary }); await load(); onChanged?.(); } });
      toastBus.success(`已改为「${label}」`, { actionLabel: "撤销", onAction: () => undoBus.undo() });
    }
  }, [cards, filters.category, onChanged, load]);

  const toggleStar = useCallback(async (card) => {
    if (!api() || !card?.id) return;
    if (onToggleStar) await onToggleStar(card);
    else await api().setStar({ cardId: card.id, starred: !card.starred });
    setCards((prev) => prev.map((item) => (item.id === card.id ? { ...item, starred: !card.starred } : item)));
    onChanged?.();
  }, [onToggleStar, onChanged]);

  if (!currentDeck && !isStarred) {
    return (
      <div className="tr-library tw-manage-pane">
        {drawer ? <TemplateDrawer decks={decks} onClose={() => setDrawer(false)} /> : null}
        <ContextMenu
          open={Boolean(deckCtx)}
          x={deckCtx?.x}
          y={deckCtx?.y}
          onClose={() => setDeckCtx(null)}
          items={deckCtx ? [
            { label: `删除词库「${deckCtx.deck.name}」`, danger: true, onClick: () => removeDeck(deckCtx.deck) },
          ] : []}
        />
        <div className="tw-book-head">
          <div className="tw-book-title">
            <strong>词库</strong>
            <span>选择词书查看卡片，或导入新的词表</span>
          </div>
          <span className="tw-spacer" />
          <button type="button" className="tw-btn tw-btn-primary" onClick={() => onImportOpenChange?.(true)}>导入词表</button>
        </div>
        {importOpen ? (
          <div className="tw-import-mask" role="dialog" aria-modal="true" aria-label="导入词表">
            <div className="tw-import-dialog">
              <div className="tw-import-dialog-head">
                <strong>导入</strong>
                <span className="tw-spacer" />
                <button type="button" className="tw-btn tw-btn-sm" onClick={() => onImportOpenChange?.(false)}>关闭</button>
              </div>
              <div className="tw-import-dialog-body">
                <ImportPane onImported={() => { load(0, false); onChanged?.(); }} />
              </div>
            </div>
          </div>
        ) : null}
        <div className="tw-book-grid">
          <button
            type="button"
            className="tw-book-card is-starred"
            onClick={() => {
              setSelectedDeck("__starred");
              setFilters({ tag: "", category: "" });
              setKeyword("");
              setSearchTerm("");
              setExtensions("");
            }}
          >
            <span className="tw-book-cover is-starred"><Icon name="star-filled" size={20} /></span>
            <span className="tw-book-info">
              <span className="tw-book-name">积累本</span>
              <span className="tw-book-sub">观看/词库中点亮星号的表达</span>
              <span className="tw-book-stats">
                <span><b>{starredCount}</b> 条收藏</span>
              </span>
            </span>
            <span className="tw-book-arrow"><Icon name="chevron-right" size={16} /></span>
          </button>
          {decks.map((deck) => (
            <button
              key={deck.id}
              type="button"
              className="tw-book-card"
              onContextMenu={(event) => {
                event.preventDefault();
                if (PROTECTED_DECK_NAMES.has(deck.name)) return;
                setDeckCtx({ x: event.clientX, y: event.clientY, deck });
              }}
              onClick={() => {
                setSelectedDeck(deck.id);
                setFilters({ tag: "", category: "" });
                setKeyword("");
                setSearchTerm("");
                setExtensions("");
              }}
            >
              <span className="tw-book-cover">{(deck.subject || "英").slice(0, 1)}</span>
              <span className="tw-book-info">
                <span className="tw-book-name">{deck.name}</span>
                <span className="tw-book-sub">{deck.subject || "英语"} · {deck.card_count} 张卡片</span>
                <span className="tw-book-stats">
                  <span><b>{deck.new_count || 0}</b> 新卡</span>
                  <span><b>{deck.due_count || 0}</b> 到期</span>
                </span>
              </span>
              <span className="tw-book-arrow"><Icon name="chevron-right" size={16} /></span>
            </button>
          ))}
          {!decks.length ? (
            <PaneEmpty
              icon="layers"
              title="还没有词书"
              description="先去「导入」一份词条，导入后会自动生成词书。"
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="tr-library tw-manage-pane">
      {drawer ? <TemplateDrawer decks={decks} onClose={() => setDrawer(false)} /> : null}
      {relationCard ? <RelationDrawer cardId={relationCard} onClose={() => setRelationCard("")} /> : null}

      {importOpen ? (
        <div className="tw-import-mask" role="dialog" aria-modal="true" aria-label="导入词表">
          <div className="tw-import-dialog">
            <div className="tw-import-dialog-head">
              <strong>导入</strong>
              <span className="tw-spacer" />
              <button type="button" className="tw-btn tw-btn-sm" onClick={() => onImportOpenChange?.(false)}>关闭</button>
            </div>
            <div className="tw-import-dialog-body">
              <ImportPane onImported={() => { load(0, false); onChanged?.(); }} />
            </div>
          </div>
        </div>
      ) : null}

      <div className="tw-book-head">
        <button type="button" className="tw-book-back" onClick={() => { setSelectedDeck(""); setCards([]); }}>
          <Icon name="chevron-left" size={14} /> 返回词书
        </button>
        <div className="tw-book-title">
          <strong>{isStarred ? <><Icon name="star-filled" size={13} /> 积累本</> : currentDeck.name}</strong>
          <span>
            {isStarred
              ? `已收藏 ${cards.length} 条 · 再点星号可移出`
              : `${currentDeck.subject || "英语"} · ${currentDeck.card_count} 张卡片 · 新卡 ${currentDeck.new_count || 0} · 到期 ${currentDeck.due_count || 0}`}
          </span>
        </div>
        <span className="tw-spacer" />
        <button type="button" className="tw-btn tw-btn-primary" onClick={() => onImportOpenChange?.(true)}>导入词表</button>
        {!isStarred ? <button type="button" className="tw-btn" onClick={() => setDrawer(true)}>卡片模板</button> : null}
      </div>

      <div className="tr-filters">
        <select value={filters.tag} onChange={(event) => setFilters((prev) => ({ ...prev, tag: event.target.value }))}>
          <option value="">全部标签</option>
          {deckTags.map((tag) => <option key={tag.tag} value={tag.tag}>{tag.tag}（{tag.count}）</option>)}
        </select>
        <select value={filters.category} onChange={(event) => setFilters((prev) => ({ ...prev, category: event.target.value }))}>
          <option value="">全部分类</option>
          <CategoryOptions stats={categoryStats} />
        </select>
        <select
          value={extensions}
          onChange={(event) => setExtensions(event.target.value)}
          title="拓展词是 AI 补充的同根词 / 易混词，默认不进复习队列"
        >
          <option value="">正式卡 + 拓展词</option>
          <option value="exclude">仅正式卡</option>
          <option value="only">仅拓展词</option>
        </select>
        <input
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setKeyword(""); } }}
          placeholder="搜索中文或英文"
        />
        {(filters.tag || filters.category || keyword || extensions) ? (
          <button
            type="button"
            className="tw-btn tw-btn-ghost"
            title="清空标签 / 分类 / 搜索 / 拓展词筛选（Esc 也可清空搜索）"
            onClick={() => { setFilters({ tag: "", category: "" }); setKeyword(""); setExtensions(""); }}
          >
            重置筛选
          </button>
        ) : null}
        <button type="button" className="tw-btn" onClick={() => { load(0, false); onChanged?.(); }}>{loading ? "加载中…" : "刷新"}</button>
        <span className="tr-filter-count">
          {loading ? "读取中" : `共 ${total} 张${cards.length < total ? ` · 已显示 ${cards.length}` : ""}`}
        </span>
      </div>

      <div className="tr-batch-bar">
        <label className="tr-batch-toggle">
          <input type="checkbox" checked={selectMode} onChange={(event) => toggleSelectMode(event.target.checked)} />
          批量选择
        </label>
        {selectMode ? (
          <>
            <span className="tr-batch-count">已选 {selectedIds.size}</span>
            <button type="button" className="tw-btn tw-btn-sm" onClick={selectAllLoaded}>全选本页</button>
            <button type="button" className="tw-btn tw-btn-sm tw-btn-ghost" onClick={batchDelete} disabled={!selectedIds.size}>删除</button>
            <button type="button" className="tw-btn tw-btn-sm" onClick={batchStar} disabled={!selectedIds.size}>加星</button>
            <button type="button" className="tw-btn tw-btn-sm" onClick={batchMastered} disabled={!selectedIds.size}>标为熟词</button>
            <select
              className="tw-btn tw-btn-sm"
              defaultValue=""
              onChange={(event) => { const value = event.target.value; if (value) { batchCategory(value); event.target.value = ""; } }}
              disabled={!selectedIds.size}
              title="批量修改分类"
            >
              <option value="">批量分类…</option>
              <CategoryOptions />
            </select>
            <button
              type="button"
              className="tw-btn tw-btn-sm tw-btn-primary"
              onClick={runAiBatch}
              disabled={!selectedIds.size || batchTask.state.status === "running"}
              title="已选卡片交给 AI 建议分类与释义，预览确认后写库（最多 30 张）"
            >
              AI 批量整理
            </button>
          </>
        ) : null}
      </div>
      <AiTaskStatus task={batchTask} label="AI 批量整理" compact />

      {aiBatch ? (
        <div className="tw-ai-batch-mask" role="dialog" aria-modal="true" aria-label="AI 批量整理建议">
          <div className="tw-ai-batch">
            <div className="tw-ai-batch-head">
              <strong>AI 批量整理建议</strong>
              <span className="tw-ai-batch-sub">共 {Object.keys(aiBatch.drafts).length} 张 · 逐项确认后写库</span>
              <span className="tw-spacer" />
              <button type="button" className="tw-btn tw-btn-sm" onClick={() => setAiBatch(null)}>取消</button>
              <button type="button" className="tw-btn tw-btn-sm tw-btn-primary" onClick={applyAiBatch}>应用所选</button>
            </div>
            <div className="tw-ai-batch-list">
              {Object.entries(aiBatch.drafts).map(([id, draft]) => (
                <div className={`tw-ai-batch-row ${draft.accept ? "is-on" : ""}`} key={id}>
                  <input type="checkbox" checked={draft.accept} onChange={(event) => mutateAiDraft(id, { accept: event.target.checked })} />
                  <span className="tw-ai-batch-word" title={draft.focus}>{draft.focus}</span>
                  <select value={draft.category} onChange={(event) => mutateAiDraft(id, { category: event.target.value })} aria-label="分类">
                    <CategoryOptions />
                  </select>
                  <input
                    className="tw-ai-batch-hint"
                    value={draft.hintZh}
                    placeholder={draft.currentHint || "（补全释义，可留空沿用原释义）"}
                    onChange={(event) => mutateAiDraft(id, { hintZh: event.target.value })}
                    aria-label="建议释义"
                  />
                  {draft.reason ? <span className="tw-ai-batch-reason" title={draft.reason}>{draft.reason}</span> : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      <div ref={listRef} className={`tr-card-list${loading && cards.length ? " is-busy" : ""}`}>
        {cards.map((card) => (
          <LibraryCardRow
            key={card.id}
            card={card}
            onOpen={setRelationCard}
            onRemove={removeOne}
            onToggleStar={toggleStar}
            onChangeCategory={changeCategory}
            onFixed={patchCard}
            selectMode={selectMode}
            selected={selectedIds.has(card.id)}
            onToggleSelect={toggleSelect}
          />
        ))}
        {!cards.length && (
          <div className="tr-table-empty">
            {loading ? "加载中…" : isStarred ? "积累本还是空的：在观看或词库里点卡片右上角的星号收藏。" : "这本词书还没有卡片。"}
          </div>
        )}
        {cards.length && cards.length < total ? (
          <div className="tr-load-more">
            <button type="button" className="tw-btn" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? "加载中…" : `加载更多（还有 ${total - cards.length} 张）`}
            </button>
          </div>
        ) : null}
      </div>
      {showBackTop ? (
        <button type="button" className="tr-backtop" onClick={backToTop} title="回到顶部" aria-label="回到顶部">↑</button>
      ) : null}
    </div>
  );
}

function WrongPane({ decks = [], onPractice, onJumpProvenance }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selectedDeck, setSelectedDeck] = useState("");
  // 错词复习：让用户自己选本轮测多少道
  const [practiceCount, setPracticeCount] = useState(10);
  const [sortBy, setSortBy] = useState("count");

  // W8-M2 错词 AI 诊断：只读，点一次诊断一个词，结果按卡片缓存在本地（不写库，闭环仍靠判分）
  const diagTargetRef = useRef(null);
  const [diagMap, setDiagMap] = useState({});
  const diagTask = useAiTask(async ({ requestId, settings }) => {
    const card = diagTargetRef.current;
    if (!card) return { ok: false, code: "E-WRONG-AI-EMPTY", message: "未选择词条" };
    const raw = await api().aiExplainWrongWord({
      focus: headlineOf(card),
      hintZh: card.hint_zh || card.prompt_zh,
      pitfall: card.pitfall,
      example: card.example_en,
      wrongCount: card.wrong_count,
      requestId, settings,
    });
    const data = raw?.data ?? raw;
    if (data?.ok === false) return data;
    setDiagMap((prev) => ({ ...prev, [card.id]: data }));
    return { ok: true };
  });
  const explainCard = (card) => { diagTargetRef.current = card; diagTask.run(); };

  const wrongAtLabel = (value) => {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getMonth() + 1}/${date.getDate()}`;
  };

  const load = useCallback(async () => {
    if (!api()) return;
    setLoading(true);
    try {
      setItems(await api().getWrongBook() || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const resetWrongCount = async (card) => {
    if (!api()?.resetWrongCount) return;
    const ok = window.confirm?.(`把「${headlineOf(card)}」的累计错误次数清零？该词仍保留在错词本。`) ?? false;
    if (!ok) return;
    try {
      const result = await api().resetWrongCount({ cardId: card.id });
      if (result && result.ok === false) throw new Error(result.message || "重置失败");
      await load();
    } catch (err) {
      window.alert?.(err?.message || "重置失败");
    }
  };

  const totalWrong = items.reduce((sum, card) => sum + (Number(card.wrong_count) || 0), 0);
  const deckGroups = decks.map((deck) => {
    const wrongItems = items.filter((card) => card.deck_id === deck.id);
    return {
      deck,
      wrongItems,
      wrongTotal: wrongItems.reduce((sum, card) => sum + (Number(card.wrong_count) || 0), 0),
    };
  }).filter((group) => group.wrongItems.length > 0);
  const currentDeck = decks.find((deck) => deck.id === selectedDeck) || null;
  const visibleItems = selectedDeck === "__all" ? items : (currentDeck ? items.filter((card) => card.deck_id === currentDeck.id) : []);
  const visibleWrong = visibleItems.reduce((sum, card) => sum + (Number(card.wrong_count) || 0), 0);
  // W5-B 错词排序：默认按错误次数（先啃硬骨头），也可按最近出错时间回顾当天翻车现场
  const sortedVisible = useMemo(() => {
    const list = [...visibleItems];
    if (sortBy === "recent") {
      list.sort((a, b) => String(b.last_wrong_at || "").localeCompare(String(a.last_wrong_at || "")));
    } else {
      list.sort((a, b) => (Number(b.wrong_count) || 0) - (Number(a.wrong_count) || 0));
    }
    return list;
  }, [visibleItems, sortBy]);

  // W8-M2 智能复练：错误次数越多、越近出错越优先，挑本轮到量组卷复测；答对由判分自动移出错词本
  const smartRehearse = () => {
    if (!visibleItems.length) return;
    const now = Date.now();
    const scored = visibleItems.map((card) => {
      const cnt = Number(card.wrong_count) || 0;
      const last = card.last_wrong_at ? Date.parse(card.last_wrong_at) : NaN;
      const days = Number.isFinite(last) ? Math.max(0, (now - last) / 86400000) : 60;
      const recency = Math.max(0, 30 - days) / 30;
      return { card, score: cnt * (1 + recency) };
    }).sort((a, b) => b.score - a.score);
    const n = Math.max(1, Math.min(practiceCount, visibleItems.length));
    onPractice(scored.slice(0, n).map((item) => item.card));
  };

  if (!selectedDeck) {
    return (
      <div className="tr-wrong tw-manage-pane">
        <div className="tw-book-grid">
          {items.length ? (
            <button type="button" className="tw-book-card" onClick={() => setSelectedDeck("__all")}>
              <span className="tw-book-cover"><Icon name="circle-x" size={20} /></span>
              <span className="tw-book-info">
                <span className="tw-book-name">全部错词</span>
                <span className="tw-book-sub">跨词库复习所有未掌握的表达</span>
                <span className="tw-book-stats">
                  <span><b>{items.length}</b> 条错词</span>
                  <span><b>{totalWrong}</b> 次错误</span>
                </span>
              </span>
              <span className="tw-book-arrow"><Icon name="chevron-right" size={16} /></span>
            </button>
          ) : null}
          {deckGroups.map(({ deck, wrongItems, wrongTotal }) => (
            <button key={deck.id} type="button" className="tw-book-card" onClick={() => setSelectedDeck(deck.id)}>
              <span className="tw-book-cover">{(deck.subject || "英").slice(0, 1)}</span>
              <span className="tw-book-info">
                <span className="tw-book-name">{deck.name}</span>
                <span className="tw-book-sub">{deck.subject || "英语"} · 错词分类</span>
                <span className="tw-book-stats">
                  <span><b>{wrongItems.length}</b> 条错词</span>
                  <span><b>{wrongTotal}</b> 次错误</span>
                </span>
              </span>
              <span className="tw-book-arrow"><Icon name="chevron-right" size={16} /></span>
            </button>
          ))}
          {!items.length ? (
            <PaneEmpty
              icon="check"
              title={loading ? "加载中…" : "错词本还是空的"}
              description={loading ? "" : "判分未通过的卡片会自动进入这里，答对后自动移出。"}
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="tr-wrong tw-manage-pane">
      <div className="tw-book-head">
        <button type="button" className="tw-book-back" onClick={() => setSelectedDeck("")}>
          <Icon name="chevron-left" size={14} /> 返回错词分类
        </button>
        <div className="tw-book-title">
          <strong>{selectedDeck === "__all" ? "全部错词" : currentDeck?.name}</strong>
          <span>{visibleItems.length} 条错词 · 累计错 {visibleWrong} 次</span>
        </div>
        <span className="tw-spacer" />
        <div className="tr-wrong-sorts" role="group" aria-label="错词排序方式">
          {[{ id: "count", label: "错误最多" }, { id: "recent", label: "最近出错" }].map((option) => (
            <button
              key={option.id}
              type="button"
              className={`tr-wrong-sort ${sortBy === option.id ? "is-on" : ""}`}
              aria-pressed={sortBy === option.id}
              onClick={() => setSortBy(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--muted)" }}>
          本轮
          <input
            type="number"
            min={1}
            max={Math.max(1, visibleItems.length)}
            value={Math.min(practiceCount, Math.max(1, visibleItems.length))}
            onChange={(event) => setPracticeCount(Math.max(1, Math.min(Math.max(1, visibleItems.length), Number(event.target.value) || 1)))}
            style={{ width: 64, padding: "4px 6px" }}
            disabled={!visibleItems.length}
          />
          题
        </label>
        <button
          type="button"
          className="tw-btn tw-btn-primary"
          disabled={!visibleItems.length}
          onClick={() => onPractice(visibleItems.slice(0, Math.max(1, Math.min(practiceCount, visibleItems.length))))}
        >
          开始错词小测（{Math.max(1, Math.min(practiceCount, visibleItems.length))}）
        </button>
        <button
          type="button"
          className="tw-btn tw-btn-ghost"
          disabled={!visibleItems.length}
          onClick={smartRehearse}
          title="按错误次数与最近出错时间智能挑词复测，答对自动移出错词本"
        >
          AI 智能复练
        </button>
      </div>
      <AiTaskStatus task={diagTask} label="AI 诊断" compact />
      <div className="tr-wrong-list">
        {sortedVisible.map((card) => (
          <div className="tr-wrong-item" key={card.id}>
            <div className="tr-wrong-main">
              <div className="tr-wrong-prompt">{headlineOf(card)}</div>
              <div className="tr-wrong-answer">{condenseHint(card.hint_zh || card.prompt_zh) || "—"}</div>
              <div className="tr-wrong-meta">
                {card.tag ? <span className="tr-pill">{card.tag}</span> : null}
                {card.last_wrong_at ? <span className="tr-wrong-when">最近错 {wrongAtLabel(card.last_wrong_at)}</span> : null}
              </div>
              {diagMap[card.id] ? (
                <div className="tr-wrong-diag">
                  {diagMap[card.id].reason ? <p><b>错因：</b>{diagMap[card.id].reason}</p> : null}
                  {diagMap[card.id].memory ? <p><b>记忆法：</b>{diagMap[card.id].memory}</p> : null}
                  {Array.isArray(diagMap[card.id].confused) && diagMap[card.id].confused.length ? (
                    <p><b>易混点：</b>{diagMap[card.id].confused.join("；")}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className="tr-wrong-side">
              <div className="tr-wrong-count">错 {card.wrong_count} 次</div>
              <button
                type="button"
                className="tr-wrong-link"
                disabled={diagTask.state.status === "running"}
                onClick={() => explainCard(card)}
              >
                AI 诊断
              </button>
              {card.example_paper_id && card.example_paragraph_id ? (
                <button
                  type="button"
                  className="tr-wrong-link"
                  onClick={() => onJumpProvenance?.({
                    paperId: card.example_paper_id,
                    paragraphId: card.example_paragraph_id,
                    exampleText: card.example_en,
                    source: card.example_source,
                  })}
                >
                  看原句
                </button>
              ) : null}
              <button
                type="button"
                className="tr-wrong-reset"
                disabled={!Number(card.wrong_count)}
                onClick={() => resetWrongCount(card)}
              >
                重置次数
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ImportPane({ onImported }) {
  const [subject, setSubject] = useState("英语");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [ai, setAi] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMessage, setAiMessage] = useState("");
  const [candidates, setCandidates] = useState([]);
  const [pasteText, setPasteText] = useState("");
  const [pasteDrafts, setPasteDrafts] = useState([]);
  const [pasteSummary, setPasteSummary] = useState(null);
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteError, setPasteError] = useState("");

  useEffect(() => {
    let alive = true;
    api()?.aiStatus?.()
      .then((status) => { if (alive) setAi(status); })
      .catch(() => { if (alive) setAi(null); });
    return () => { alive = false; };
  }, []);

  // W4-C 未完成导入的暂存恢复：崩溃/断电后 pending 行会残留，这里给出可读入口
  const [staging, setStaging] = useState(null);
  const [stagingBusy, setStagingBusy] = useState(false);
  const loadStaging = useCallback(async () => {
    try {
      const summary = await api()?.getStagingSummary?.({});
      setStaging(summary && typeof summary === "object" ? summary : null);
    } catch { /* 读取失败不打扰 */ }
  }, []);
  useEffect(() => { loadStaging(); }, [loadStaging]);
  const recoverStaged = async () => {
    setStagingBusy(true);
    try {
      const res = await api()?.recoverStagedImports?.({});
      const recovered = Number(res?.recovered) || 0;
      toastBus.success(recovered ? `已恢复入库 ${recovered} 条暂存题` : "没有可恢复的暂存题");
      await loadStaging();
      onImported?.();
    } catch (err) {
      toastBus.error(err?.message || "恢复暂存失败");
    } finally { setStagingBusy(false); }
  };
  const clearStaged = async () => {
    if (!window.confirm?.("清空所有未完成的导入暂存？已入库的题不受影响。")) return;
    setStagingBusy(true);
    try {
      const res = await api()?.clearStagedQuestions?.({ status: "pending" });
      toastBus.success(`已清空暂存 ${Number(res?.deleted) || 0} 条`);
      await loadStaging();
    } catch (err) {
      toastBus.error(err?.message || "清空暂存失败");
    } finally { setStagingBusy(false); }
  };

  const runAiEnrich = async () => {
    if (!api()) return;
    setAiBusy(true);
    setAiMessage("");
    try {
      const response = await api().aiEnrich({ batchId: result?.batchId });
      if (response?.success) {
        setAiMessage(`AI 生成候选 ${response.added || 0} 条（扫描待确认 ${response.scanned || 0} 行）`);
        const list = await api().candidates({ status: "pending" });
        setCandidates(Array.isArray(list) ? list : []);
      } else {
        setAiMessage(response?.message || "AI 整理失败");
      }
    } catch (err) {
      setAiMessage(err?.message || "AI 整理失败");
    } finally {
      setAiBusy(false);
    }
  };

  const confirmAll = async () => {
    if (!api()) return;
    setAiBusy(true);
    try {
      const response = await api().confirmCandidates({ ids: candidates.map((item) => item.id) });
      setAiMessage(`已采纳 ${response?.inserted || 0} 条，可在卡片库查看`);
      setCandidates([]);
      onImported?.();
    } catch (err) {
      setAiMessage(err?.message || "采纳失败");
    } finally {
      setAiBusy(false);
    }
  };

  const rebuildAll = async () => {
    if (!api()) return;
    if (!window.confirm?.("会先备份当前插件库，然后清空全部卡片与复习记录。确定重建吗？")) return;
    setAiBusy(true);
    try {
      const response = await api().rebuild({ confirm: true });
      setAiMessage(response?.success ? `已重建，备份：${response.backupRel || "无"}` : response?.message || "重建失败");
      setResult(null);
      onImported?.();
    } catch (err) {
      setAiMessage(err?.message || "重建失败");
    } finally {
      setAiBusy(false);
    }
  };

  const pick = async () => {
    if (!api()) {
      setError("当前窗口没有加载到导入接口，请重启应用后再试。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await api().importFile({ subject });
      if (response?.canceled) return;
      setResult(response);
      onImported?.(response);
      loadStaging();
    } catch (err) {
      setError(err?.message || "导入失败");
    } finally {
      setBusy(false);
    }
  };

  const runPasteExtract = async () => {
    if (!api()?.paper?.importAiExtract) {
      setPasteError("当前窗口没有加载到 AI 抽取接口，请重启应用");
      return;
    }
    setPasteBusy(true);
    setPasteError("");
    setPasteDrafts([]);
    setPasteSummary(null);
    try {
      const response = await api().paper.importAiExtract({ text: pasteText });
      const data = response?.data ?? response;
      if (!data || data.ok === false) {
        setPasteError((data && data.message) || "AI 抽取失败");
        return;
      }
      setPasteDrafts(Array.isArray(data.drafts) ? data.drafts : []);
      setPasteSummary(data.summary || null);
    } catch (err) {
      setPasteError(err?.message || "AI 抽取失败");
    } finally {
      setPasteBusy(false);
    }
  };

  const commitPaste = async () => {
    const readyCount = pasteDrafts.filter((draft) => draft.status === "ready").length;
    if (!readyCount) {
      setPasteError("没有就绪草稿可入库");
      return;
    }
    if (!window.confirm?.(`将 ${readyCount} 条就绪草稿写入「AI 导入」词库（focus 相同自动跳过）。继续？`)) return;
    setPasteBusy(true);
    setPasteError("");
    try {
      const response = await api().paper.importAiCommit({ drafts: pasteDrafts });
      const data = response?.data ?? response;
      if (!data || data.ok === false) {
        setPasteError((data && data.message) || "入库失败");
        return;
      }
      setPasteSummary((prev) => ({ ...(prev || {}), committed: data.inserted, commitSkipped: data.skipped, deckName: data.deckName }));
      onImported?.();
    } catch (err) {
      setPasteError(err?.message || "入库失败");
    } finally {
      setPasteBusy(false);
    }
  };

  return (
    <div className="tr-import tw-manage-pane">
      {staging && Number(staging.pending) > 0 ? (
        <div className="tr-import-card tr-staging-warn">
          <h3>有未完成的导入暂存</h3>
          <p>
            检测到 <b>{staging.pending}</b> 条待处理暂存题（可能是上次导入被中断/断电）。已入库的题不受影响，
            可尝试恢复写入，或直接清空暂存。
          </p>
          <div className="tr-ai-box">
            <button type="button" className="tw-btn tw-btn-primary" onClick={recoverStaged} disabled={stagingBusy}>
              {stagingBusy ? "恢复中…" : "尝试恢复入库"}
            </button>
            <button type="button" className="tw-btn tw-btn-ghost" onClick={clearStaged} disabled={stagingBusy}>
              清空暂存
            </button>
          </div>
        </div>
      ) : null}
      <div className="tr-import-card">
        <h3>导入英语学习词条</h3>
        <p>支持 Word 表格（.docx）、CSV、TSV、TXT。Word 里需要是一张 8 列表格；CSV 可以带表头，也可以按 8 列固定顺序。</p>
        <p>导入后会按标签与句型线索自动归入「生词 / 写作词汇 / 词组」，可在卡片库一键改类。</p>
        <label className="tr-field">
          <span>科目</span>
          <input value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="英语" />
        </label>
        <button type="button" className="tw-btn tw-btn-primary" onClick={pick} disabled={busy}>
          {busy ? "解析中…" : "选择文件并导入"}
        </button>
        <p className="tw-muted">重复导入同一份文件不会产生重复卡片；导入结果会显示新增和跳过条数。</p>
      </div>

      <div className="tr-import-card">
        <h3>AI 粘贴文本整理（P1）</h3>
        <p>粘贴文档文字，AI 按「考点词组」抽成标准草稿；格式不一致、截断或混入中文会标「待人工修」。此区仅预览与校验，不改动现有词库。</p>
        <textarea
          className="tw-input"
          rows={5}
          placeholder="粘贴文档文字…"
          value={pasteText}
          onChange={(event) => setPasteText(event.target.value)}
        />
        <button type="button" className="tw-btn tw-btn-primary" onClick={runPasteExtract} disabled={pasteBusy || !pasteText.trim()}>
          {pasteBusy ? "AI 抽取中…" : "AI 抽取并校验"}
        </button>
        {pasteError ? <p className="tw-error">{pasteError}</p> : null}
        {pasteSummary ? (
          <p className="tw-muted">
            共 {pasteSummary.total} 条：就绪 {pasteSummary.ready}，待人工修 {pasteSummary.needsReview}。
            {pasteSummary.committed != null ? ` 已入库 ${pasteSummary.committed} 条，跳过 ${pasteSummary.commitSkipped ?? 0} 条（${pasteSummary.deckName || "AI 导入"}）。` : ""}
          </p>
        ) : null}
        {pasteDrafts.some((draft) => draft.status === "ready") ? (
          <button type="button" className="tw-btn tw-btn-primary" style={{ marginTop: 8 }} onClick={commitPaste} disabled={pasteBusy}>
            {pasteBusy ? "入库中…" : `确认入库（就绪 ${pasteDrafts.filter((d) => d.status === "ready").length} 条）`}
          </button>
        ) : null}
        {pasteDrafts.length ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {pasteDrafts.map((draft) => (
              <div key={draft.index} style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 8 }}>
                <div>
                  <b>{draft.normalized.focus || "（空）"}</b>{" "}
                  <span style={{ color: draft.status === "ready" ? "#15803d" : "#b45309" }}>
                    {draft.status === "ready" ? "就绪" : "待人工修"}
                  </span>
                </div>
                <div className="tw-muted">词块：{draft.normalized.blocks.join(" · ") || "—"}</div>
                {draft.normalized.hint ? <div className="tw-muted">释义：{draft.normalized.hint}</div> : null}
                {draft.warnings.length ? <div style={{ color: "#b45309" }}>校验：{draft.warnings.map((w) => WARNING_LABELS[w.code] || w.code).join("；")}</div> : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="tr-import-card tr-import-map">
        <h3>字段映射</h3>
        <table className="tr-map-table">
          <tbody>
            <tr><td>中文翻译</td><td>例句的中文对照</td></tr>
            <tr><td>英文例句</td><td>例句与上下文</td></tr>
            <tr><td>推荐句型 / 核心表达</td><td>跟打与小测的目标</td></tr>
            <tr><td>中文触发词 / 可替换表达</td><td>释义与近义表达</td></tr>
            <tr><td>中文信息功能</td><td>标签，用于筛选</td></tr>
            <tr><td>避坑提醒</td><td>观看模式下的提示</td></tr>
            <tr><td>序号</td><td>排序与来源追踪</td></tr>
            <tr><td>音标</td><td>可选，单个音标或「英 /…/ 美 /…/」两段都行</td></tr>
            <tr><td>推荐表达 / 高频搭配 / 议论文用法</td><td>可选，整段贴也行：「a performance appraisal（绩效考核）、an objective appraisal（客观评估）」会自动拆成英文 + 中文</td></tr>
          </tbody>
        </table>
      </div>

      {result ? (
        <div className="tr-import-result">
          <strong>导入完成：{result.deck?.name}</strong>
          <span>
            解析 {result.parsed} 条，就绪 {result.ready ?? result.inserted} 条，新增 {result.inserted} 条，跳过重复 {result.skipped} 条
            {result.merged ? `，合并相近表达 ${result.merged} 条` : ""}
            {result.needsReview ? `，${result.needsReview} 条待确认` : ""}
            {result.rejected ? `，${result.rejected} 条无法抽取` : ""}
            {result.errorCount ? `，${result.errorCount} 条格式问题` : ""}。
          </span>
          <div className="tr-ai-box">
            {ai?.available ? (
              <button type="button" className="tw-btn" onClick={runAiEnrich} disabled={aiBusy}>
                {aiBusy ? "AI 整理中…" : "AI 整理待确认行"}
              </button>
            ) : (
              <span className="tw-muted">未配置 AI：规则结果已可用，不影响跟打与复习。</span>
            )}
            {candidates.length ? (
              <button type="button" className="tw-btn tw-btn-primary" onClick={confirmAll} disabled={aiBusy}>
                采纳全部候选（{candidates.length}）
              </button>
            ) : null}
            {aiMessage ? <span className="tw-muted">{aiMessage}</span> : null}
          </div>
          {result.errors?.length ? (
            <ul>
              {result.errors.map((item, index) => <li key={index}>第 {item.row} 行：{item.message}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="tr-danger-zone">
        <div className="tr-danger-title">数据维护</div>
        <div className="tr-danger-actions">
          <button type="button" className="tw-btn tw-btn-danger" onClick={rebuildAll} disabled={aiBusy}>
            重建词库（清空并重新导入）
          </button>
        </div>
        <div className="tw-muted">重建会先备份，再清空全部卡片与复习记录。</div>
        {aiMessage ? <div className="tw-muted">{aiMessage}</div> : null}
      </div>

      {error ? (
        <div className="tw-error tw-error-inline">
          <span>{error}</span>
          <button type="button" className="tw-btn tw-btn-sm" onClick={pick} disabled={busy}>
            {busy ? "重试中…" : "重试导入"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------ 阅读 ------------------------------ */

function PaperPane({ onReview, onLibraryChanged, jump }) {
  const [papers, setPapers] = useState([]);
  const [current, setCurrent] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [jumpParagraphId, setJumpParagraphId] = useState("");
  const [paperCtx, setPaperCtx] = useState(null);

  const loadPapers = useCallback(async () => {
    if (!api()?.paper) return;
    try {
      setPapers((await api().paper.list()) || []);
    } catch (err) {
      setError(err?.message || "读取阅读列表失败");
    }
  }, []);

  useEffect(() => { loadPapers(); }, [loadPapers]);

  const openPaper = useCallback(async (paperId) => {
    if (!api()?.paper) return;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const data = await api().paper.get({ paperId });
      if (!data?.ok) {
        setError(data?.message || "打开试卷失败");
        return;
      }
      setCurrent(data);
    } catch (err) {
      setError(err?.message || "打开试卷失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!jump?.paperId) return;
    setJumpParagraphId(jump.paragraphId || "");
    openPaper(jump.paperId);
  }, [jump?.at, jump?.paperId, jump?.paragraphId, openPaper]);

  const importPaper = async () => {
    if (!api()?.paper) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api().paper.importFile();
      if (result?.canceled) return;
      await loadPapers();
      if (result?.paperId) await openPaper(result.paperId);
      setNotice(`已导入《${result.title}》：${result.paragraphs} 段 · ${String(result.kind || "").toUpperCase()}`);
    } catch (err) {
      setError(err?.message || "导入失败");
    } finally {
      setBusy(false);
    }
  };

  const importArticle = async () => {
    if (!api()?.paper?.aiArticlePick) {
      setError("当前版本不支持 AI 出题，请重启应用后再试");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api().paper.aiArticlePick({});
      if (result?.canceled) return;
      if (result?.ok === false) {
        setError(result.message || "AI 出题失败");
        return;
      }
      const count = result?.count || result?.articles?.length || 0;
      const errors = Array.isArray(result?.errors) ? result.errors : [];
      await loadPapers();
      const firstId = result?.paperIds?.[0] || result?.articles?.[0]?.paperId;
      if (firstId) await openPaper(firstId);
      setNotice(`已识别 ${count} 篇外刊文章并各出 5 题${errors.length ? `；${errors.length} 篇未出题：${errors[0]?.message || ""}` : ""}`);
    } catch (err) {
      setError(err?.message || "AI 出题失败");
    } finally {
      setBusy(false);
    }
  };

  const regenerateQuestions = async (paper) => {
    if (!api()?.paper?.aiArticleGenerate) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const raw = await api().paper.aiArticleGenerate({ paperId: paper.id });
      const data = raw?.data ?? raw;
      if (raw?.ok === false || data?.ok === false) {
        setError(raw?.message || data?.message || "重新出题失败");
        return;
      }
      await openPaper(paper.id);
      setNotice(`已重新生成 ${data?.questions ?? 5} 道题与解析。`);
    } catch (err) {
      setError(err?.message || "重新出题失败");
    } finally {
      setBusy(false);
    }
  };

  const uploadAnswer = async (paper) => {
    if (!api()?.paper?.answerImport) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api().paper.answerImport({ paperId: paper.id });
      if (result?.canceled) return;
      if (result?.ok === false) { setError(result.message || "解析卷导入失败"); return; }
      await loadPapers();
      setNotice(`已上传解析卷：识别 ${result.questionCount || 0} 题`);
    } catch (err) {
      setError(err?.message || "解析卷导入失败");
    } finally {
      setBusy(false);
    }
  };

  const repairExamples = async (paper) => {
    if (!api()?.paper?.exampleRepair) return;
    if (!window.confirm?.(`用《${paper.title}》正文原句修复词表型例句？`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const raw = await api().paper.exampleRepair({ paperId: paper.id, dryRun: false });
      const data = raw?.data ?? raw;
      if (data?.ok === false) { setError(data.message || "修复失败"); return; }
      setNotice(`已修复 ${data?.repaired ?? 0} 条词表型例句`);
      onLibraryChanged?.();
    } catch (err) {
      setError(err?.message || "修复失败");
    } finally {
      setBusy(false);
    }
  };

  const removePaper = async (paper) => {
    if (!window.confirm?.(`删除《${paper.title}》？会移入回收站，可随时恢复；词库里的卡片不会删除。`)) return;
    try {
      await api().paper.remove({ paperId: paper.id });
      if (current?.paper?.id === paper.id) setCurrent(null);
      await loadPapers();
    } catch (err) {
      setError(err?.message || "删除失败");
    }
  };

  if (!api()?.paper) {
    return <div className="tw-pane tw-pane-empty"><strong>当前窗口没有加载到阅读接口</strong><span>请重启应用后再试。</span></div>;
  }

  return (
    <div className={`paper-pane ${current ? "is-reading" : ""}`}>
      <ContextMenu
        open={Boolean(paperCtx)}
        x={paperCtx?.x}
        y={paperCtx?.y}
        onClose={() => setPaperCtx(null)}
        items={paperCtx ? [
          { label: "打开试卷", onClick: () => openPaper(paperCtx.paper.id) },
          { type: "separator" },
          { label: "删除阅读材料", danger: true, onClick: () => removePaper(paperCtx.paper) },
        ] : []}
      />
      {!current ? (
        <>
          <div className="paper-toolbar" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="tw-btn tw-btn-ghost" onClick={importArticle} disabled={busy}>
              {busy ? "处理中…" : "导入外刊文章 · AI 出题"}
            </button>
            <button type="button" className="tw-btn tw-btn-primary" onClick={importPaper} disabled={busy}>
              {busy ? "导入中…" : "导入 PDF / Word"}
            </button>
          </div>
          {notice ? <div className="paper-notice">{notice}</div> : null}
          {error ? <div className="tw-error">{error}</div> : null}
          <div className="paper-grid">
            {papers.map((paper) => (
              <div
                key={paper.id}
                className="wp-card"
                role="button"
                tabIndex={0}
                onClick={() => openPaper(paper.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setPaperCtx({ x: event.clientX, y: event.clientY, paper });
                }}
                onKeyDown={(event) => { if (event.key === "Enter") openPaper(paper.id); }}
              >
                <div className="wp-card-top">
                  <strong>{paper.title}</strong>
                  <span className="wp-chip">
                    {paper.origin === "article" ? "AI 出题" : String(paper.kind || "").toUpperCase()}
                  </span>
                </div>
                <span className="wp-card-sub">
                  {paper.origin === "article"
                    ? `外刊文章${paper.created_at ? ` · ${new Date(paper.created_at).toLocaleDateString()}` : ""}`
                    : `来源：本地导入${paper.created_at ? ` · ${new Date(paper.created_at).toLocaleDateString()}` : ""}`}
                </span>
                <p className="wp-card-summary">{paper.paragraph_count} 段 · {paper.mark_count} 处标记 · {paper.card_count} 词已入库</p>
                <div className="paper-actions" onClick={(event) => event.stopPropagation()}>
                  {paper.origin === "article" ? (
                    <button type="button" className="wp-card-act" onClick={() => regenerateQuestions(paper)}>重新出题</button>
                  ) : (
                    <>
                      <button type="button" className="wp-card-act" onClick={() => uploadAnswer(paper)}>上传解析卷</button>
                      <button type="button" className="wp-card-act" onClick={() => repairExamples(paper)}>修复词表例句</button>
                    </>
                  )}
                  <button
                    type="button"
                    className="wp-card-del"
                    aria-label={`删除「${paper.title || paper.name || ''}」`}
                    title="删除该材料"
                    onClick={() => removePaper(paper)}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
            {!papers.length ? (
              <div className="paper-empty">
                <PaneEmpty
                  icon="file-text"
                  title="还没有阅读材料"
                  description="导入 PDF / Word 试卷，或上传外刊文章（PDF / Word / TXT / Markdown）由 AI 拆篇并按考试风格出 5 道题。"
                  actions={(
                    <>
                      <button type="button" className="tw-btn tw-btn-primary" onClick={importPaper} disabled={busy}>
                        {busy ? "导入中…" : "导入 PDF / Word"}
                      </button>
                      <button type="button" className="tw-btn tw-btn-ghost" onClick={importArticle} disabled={busy}>
                        导入外刊文章 · AI 出题
                      </button>
                    </>
                  )}
                />
              </div>
            ) : null}
          </div>
          {loading ? <div className="paper-loading">打开中…</div> : null}
        </>
      ) : (
        <>
          <div className="paper-reader-head">
            <button type="button" className="tw-btn tw-btn-ghost" onClick={() => { setCurrent(null); loadPapers(); }}>
              <Icon name="chevron-left" size={14} /> 全部试卷
            </button>
            <div className="paper-reader-title">
              <strong>{current.paper.title}</strong>
              <span>{current.paper.origin === "article" ? "AI 出题" : String(current.paper.kind || "").toUpperCase()} · {current.paragraphs.length} 段 · {current.markCount} 处标记</span>
            </div>
            <span className="tw-spacer" />

            {current.paper.origin === "article" ? (
              <button type="button" className="tw-btn tw-btn-ghost" onClick={() => regenerateQuestions(current.paper)} disabled={busy}>
                {busy ? "重新出题中…" : "重新出题"}
              </button>
            ) : null}
            <button type="button" className="tw-btn" onClick={importPaper} disabled={busy}>{busy ? "导入中…" : "导入新试卷"}</button>
          </div>
          {notice ? <div className="paper-notice">{notice}<button type="button" className="paper-link-btn" onClick={onReview}>去复习</button></div> : null}
          {error ? <div className="tw-error">{error}</div> : null}
          <div className="paper-reader-body">
            <React.Suspense fallback={<div className="tw-pane tw-pane-empty"><span>正在载入阅读器…</span></div>}>
              <PaperReader paperId={current.paper.id} targetParagraphId={jumpParagraphId} targetExampleText={jump?.exampleText || ""} />
            </React.Suspense>
          </div>

        </>
      )}
    </div>
  );
}

/* ============================================================
 * W5-A 学习看板
 *
 * 只读聚合，回答三个问题：今天完成得怎么样、这周有没有坚持、
 * 拉长间隔后正确率还能不能撑住。图表全用 div/SVG 手绘，
 * 不引图表库，避免为一次浏览加一坨依赖。
 * ============================================================ */

const OVERVIEW_STATE_LABELS = ["新卡", "学习中", "复习中", "重学"];
const OVERVIEW_RATING_META = {
  1: { label: "重来", tone: "bad" },
  2: { label: "困难", tone: "warn" },
  3: { label: "良好", tone: "good" },
  4: { label: "简单", tone: "accent" },
};
const shortDay = (day) => String(day || "").slice(5);

/** 环形进度：给「今日任务完成度」一个一眼能看懂的比例。 */
function GoalRing({ done, planned }) {
  const ratio = planned > 0 ? Math.min(1, done / planned) : 0;
  const radius = 40;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg className="tw-ring" viewBox="0 0 96 96" role="img" aria-label={`今日完成 ${Math.round(ratio * 100)}%`}>
      <circle cx="48" cy="48" r={radius} className="tw-ring-track" />
      <circle
        cx="48"
        cy="48"
        r={radius}
        className="tw-ring-bar"
        strokeDasharray={`${circumference * ratio} ${circumference}`}
        transform="rotate(-90 48 48)"
      />
      <text x="48" y="46" className="tw-ring-value">{Math.round(ratio * 100)}%</text>
      <text x="48" y="64" className="tw-ring-label">{done}/{planned}</text>
    </svg>
  );
}

/**
 * W8-M1 AI 学习诊断报告卡片：只读调用主进程聚合 + AI 生成结构化诊断。
 * 复用 W7 的 useAiTask / AiTaskStatus（进度/取消/换模型重试）。
 */
function StudyDiagnosisCard() {
  const [report, setReport] = useState(null);
  const task = useAiTask(async ({ requestId, settings }) => {
    const raw = await api().aiDiagnose({ requestId, settings });
    const data = raw?.data ?? raw;
    if (data?.ok === false) return data;
    if (data?.report) { setReport(data.report); return { ok: true }; }
    return { ok: false, code: "E-RPT-EMPTY", message: "AI 未返回诊断" };
  });
  const running = task.state.status === "running";
  const regenerate = () => { setReport(null); task.run(); };

  const listBlock = (title, items, tone) => (Array.isArray(items) && items.length ? (
    <div className="tw-diag-block">
      <span className={`tw-diag-block-title is-${tone}`}>{title}</span>
      <ul className="tw-diag-list">
        {items.map((text, i) => <li key={`${tone}-${i}`}>{text}</li>)}
      </ul>
    </div>
  ) : null);

  return (
    <section className="tw-stats-card is-wide tw-diagnosis">
      <div className="tw-stats-card-head">
        <strong>AI 学习诊断</strong>
        <span className="tw-stats-card-meta">基于近 14 天复习数据与错词生成，仅供参考</span>
        <span className="tw-spacer" />
        <button type="button" className="tw-btn tw-btn-ghost tw-btn-sm" onClick={regenerate} disabled={running}>
          {running ? "诊断中…" : report ? "重新诊断" : "生成诊断报告"}
        </button>
      </div>
      <AiTaskStatus task={task} label="AI 诊断" compact />
      {report ? (
        <div className="tw-diag-body">
          <div className="tw-diag-head">
            <p className="tw-diag-headline">{report.headline || "学习诊断"}</p>
            {report.level ? <span className="tw-diag-level">{report.level}</span> : null}
          </div>
          <div className="tw-diag-grid">
            {listBlock("优势", report.strengths, "good")}
            {listBlock("薄弱点", report.weaknesses, "warn")}
            {listBlock("建议", report.advice, "accent")}
            {listBlock("下一步", report.nextSteps, "info")}
          </div>
          {Array.isArray(report.focusWords) && report.focusWords.length ? (
            <div className="tw-diag-focus">
              <span className="tw-diag-block-title is-warn">重点复习</span>
              <div className="tw-diag-chips">
                {report.focusWords.map((word, i) => <span key={`fw-${i}`} className="tw-diag-chip">{word}</span>)}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        !running && task.state.status !== "error" ? (
          <p className="tw-stats-empty">点击「生成诊断报告」，让 AI 结合你的正确率、复习间隔、掌握度与错词，给出一份可执行的诊断。</p>
        ) : null
      )}
    </section>
  );
}

function OverviewPane({ dailyNewGoal = 20 }) {
  const [data, setData] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!api()?.studyOverview) {
      setError("当前窗口没有加载到学习看板接口，请重启应用后再试。");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const [overview, base] = await Promise.all([api().studyOverview({ days: 14 }), api().getStats()]);
      setData(overview);
      setStats(base);
    } catch (err) {
      setError(err?.message || "读取学习数据失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const daily = data?.daily || [];
  const peak = Math.max(1, ...daily.map((item) => item.reviewed));
  const doneToday = stats?.reviewedToday || 0;
  // 今日任务 = 到期 + 按每日新词目标取的新词，避免把几千张新卡算成「今天必须做完」
  const planned = Math.max(1, (stats?.dueCount || 0) + Math.min(stats?.newCount || 0, Math.max(0, Number(dailyNewGoal) || 0)));
  const stateTotal = (data?.states || []).reduce((sum, item) => sum + item.count, 0);
  const ratingTotal = (data?.ratings || []).reduce((sum, item) => sum + item.count, 0);
  const wrongNet = daily.reduce((sum, item) => sum + item.wrongNew - item.wrongResolved, 0);

  return (
    <div className="tw-pane tw-stats">
      <header className="tw-stats-head">
        <span className="tw-spacer" />
        <button type="button" className="tw-btn tw-btn-ghost" onClick={load} disabled={loading}>
          {loading ? "统计中…" : "刷新"}
        </button>
      </header>

      {error ? <div className="tw-error">{error}</div> : null}

      <section className="tw-stats-kpis" aria-label="今日概览">
        <div className="tw-stat-card is-today">
          <div>
            <span className="tw-stat-label">今日任务</span>
            <strong className="tw-stat-value">{doneToday}<small> / {planned}</small></strong>
            <span className="tw-stat-note">
              到期 {stats?.dueCount || 0} · 新词目标 {Math.max(0, Number(dailyNewGoal) || 0)}
            </span>
          </div>
          <GoalRing done={doneToday} planned={planned} />
        </div>
        <div className="tw-stat-card">
          <span className="tw-stat-label">今日正确率</span>
          <strong className="tw-stat-value">{stats?.accuracy == null ? "—" : `${stats.accuracy}%`}</strong>
          <span className="tw-stat-note">答对 {stats?.correctToday || 0} 次</span>
        </div>
        <div className="tw-stat-card">
          <span className="tw-stat-label">连续打卡</span>
          <strong className="tw-stat-value">{data?.streak ?? 0}<small> 天</small></strong>
          <span className="tw-stat-note">14 天内最长 {data?.longestStreak ?? 0} 天 · 活跃 {data?.activeDays ?? 0} 天</span>
        </div>
        <div className="tw-stat-card">
          <span className="tw-stat-label">待复习</span>
          <strong className="tw-stat-value">{stats?.dueCount || 0}</strong>
          <span className="tw-stat-note">错词 {stats?.wrongCount || 0} · 已熟 {stats?.masteredCount || 0}</span>
        </div>
      </section>

      <StudyDiagnosisCard />

      <section className="tw-stats-grid">
        <div className="tw-stats-card is-wide">
          <div className="tw-stats-card-head">
            <strong>近 14 天复习</strong>
            <span className="tw-stats-card-meta">
              共 {data?.totals?.reviewed ?? 0} 次 · 正确率 {data?.totals?.accuracy == null ? "—" : `${data.totals.accuracy}%`}
            </span>
          </div>
          <div className="tw-stats-bars" role="img" aria-label="近 14 天每日复习次数柱状图">
            {daily.map((item) => {
              const barPx = item.reviewed ? Math.max(6, Math.round((item.reviewed / peak) * 96)) : 2;
              const correctPx = item.reviewed ? Math.round((item.correct / item.reviewed) * barPx) : 0;
              return (
                <div className="tw-stats-bar-col" key={item.day} title={`${item.day}：复习 ${item.reviewed} 次，答对 ${item.correct} 次`}>
                  <div className="tw-stats-bar" style={{ height: `${barPx}px` }}>
                    <span className="tw-stats-bar-ok" style={{ height: `${correctPx}px` }} />
                  </div>
                  <span className="tw-stats-bar-day">{shortDay(item.day)}</span>
                </div>
              );
            })}
          </div>
          <div className="tw-stats-legend">
            <span><i className="is-ok" />答对</span>
            <span><i className="is-miss" />答错</span>
          </div>
        </div>

        <div className="tw-stats-card">
          <div className="tw-stats-card-head">
            <strong>间隔 × 正确率</strong>
            <span className="tw-stats-card-meta">拉长间隔后还稳不稳</span>
          </div>
          <ul className="tw-stats-intervals">
            {(data?.intervals || []).map((item) => (
              <li key={item.key}>
                <span className="tw-stats-interval-label">{item.label}</span>
                <span className="tw-stats-track">
                  <span
                    className={`tw-stats-track-fill ${item.accuracy == null ? "is-empty" : item.accuracy >= 85 ? "is-good" : item.accuracy >= 65 ? "is-warn" : "is-bad"}`}
                    style={{ width: `${item.accuracy ?? 0}%` }}
                  />
                </span>
                <span className="tw-stats-interval-value">{item.accuracy == null ? "—" : `${item.accuracy}%`}</span>
                <span className="tw-stats-interval-count">{item.total} 次</span>
              </li>
            ))}
          </ul>
          {!data?.intervals?.some((item) => item.total) ? <p className="tw-stats-empty">还没有足够的复习记录，做几轮复习后这里会出现分层正确率。</p> : null}
        </div>

        <div className="tw-stats-card">
          <div className="tw-stats-card-head">
            <strong>掌握度分布</strong>
            <span className="tw-stats-card-meta">{stateTotal} 张卡</span>
          </div>
          <div className="tw-stats-stack" role="img" aria-label="卡片掌握度分布">
            {(data?.states || []).map((item, i) => (
              <span
                key={item.state}
                className={`tw-stats-stack-seg is-s${i}`}
                style={{ flexGrow: item.count || 0 }}
                title={`${OVERVIEW_STATE_LABELS[i]}：${item.count}`}
              />
            ))}
          </div>
          <ul className="tw-stats-legend is-grid">
            {(data?.states || []).map((item, i) => (
              <li key={item.state}><i className={`is-s${i}`} />{OVERVIEW_STATE_LABELS[i]} <b>{item.count}</b></li>
            ))}
          </ul>
        </div>

        <div className="tw-stats-card">
          <div className="tw-stats-card-head">
            <strong>评级分布</strong>
            <span className="tw-stats-card-meta">近 14 天 {ratingTotal} 次</span>
          </div>
          <ul className="tw-stats-intervals is-rating">
            {(data?.ratings || []).map((item) => {
              const meta = OVERVIEW_RATING_META[item.rating] || { label: String(item.rating), tone: "good" };
              const percent = ratingTotal ? Math.round((item.count / ratingTotal) * 100) : 0;
              return (
                <li key={item.rating}>
                  <span className="tw-stats-interval-label">{meta.label}</span>
                  <span className="tw-stats-track">
                    <span className={`tw-stats-track-fill is-${meta.tone}`} style={{ width: `${percent}%` }} />
                  </span>
                  <span className="tw-stats-interval-value">{percent}%</span>
                  <span className="tw-stats-interval-count">{item.count} 次</span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="tw-stats-card is-wide">
          <div className="tw-stats-card-head">
            <strong>错词变化</strong>
            <span className="tw-stats-card-meta">14 天净 {wrongNet > 0 ? `+${wrongNet}` : wrongNet} 条</span>
          </div>
          <div className="tw-stats-wrong">
            {daily.map((item) => {
              const net = item.wrongNew - item.wrongResolved;
              return (
                <div className="tw-stats-wrong-col" key={item.day} title={`${item.day}：新增 ${item.wrongNew} · 解决 ${item.wrongResolved}`}>
                  <span className={`tw-stats-wrong-bar ${net > 0 ? "is-up" : net < 0 ? "is-down" : "is-flat"}`} style={{ height: `${Math.max(12, Math.min(44, Math.abs(net) * 10 + 10))}px` }} />
                  <span className="tw-stats-bar-day">{shortDay(item.day)}</span>
                </div>
              );
            })}
          </div>
          <p className="tw-stats-empty">
            柱子向上代表这天新进错词本，向下代表清掉的错词；净增长期为正，说明新词进得比消化快。
          </p>
        </div>
      </section>
    </div>
  );
}

/* ------------------------------ 主页面 ------------------------------ */

function SentenceTab() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(null);
  // W5-C 长难句深化：按「练没练过」筛，练得多的排前面，方便回头复练难句
  const [filter, setFilter] = useState("all");
  const [sortBy, setSortBy] = useState("practice");
  // 阅读 / 练习 双视图；ctx 为列表右键菜单
  const [view, setView] = useState("read");
  const [ctx, setCtx] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const raw = await api()?.paper?.sentences?.({ limit: 30 });
        const data = raw?.data ?? raw;
        if (!cancelled) setItems(Array.isArray(data?.items) ? data.items : []);
      } catch { /* 忽略 */ } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const open = (item) => setActive(item);

  const removeSentence = async (item) => {
    if (!item) return;
    try {
      const raw = await api()?.paper?.sentenceDelete?.({ sentenceId: item.id });
      const data = raw?.data ?? raw;
      if (data?.ok === false) { toastBus.error(data.message || "删除失败"); return; }
      setItems((prev) => prev.filter((entry) => entry.id !== item.id));
      if (active?.id === item.id) setActive(null);
      toastBus.success("已删除长难句，并解除阅读里的标记");
    } catch (error) {
      toastBus.error(error?.message || "删除失败");
    }
  };

  const markPracticed = (id) => setItems((prev) => prev.map((entry) => (
    entry.id === id
      ? { ...entry, practiceCount: (Number(entry.practiceCount) || 0) + 1, practiceStatus: "practiced" }
      : entry
  )));

  const visible = useMemo(() => {
    const list = items.filter((item) => {
      if (filter === "todo") return !Number(item.practiceCount);
      if (filter === "done") return Number(item.practiceCount) > 0;
      return true;
    });
    if (sortBy === "practice") list.sort((a, b) => (Number(b.practiceCount) || 0) - (Number(a.practiceCount) || 0));
    return list;
  }, [items, filter, sortBy]);

  return (
    <div className="tw-pane tw-sentence-tab">
      <ContextMenu
        open={Boolean(ctx)}
        x={ctx?.x}
        y={ctx?.y}
        onClose={() => setCtx(null)}
        items={ctx ? [
          { label: "查看成分拆解", onClick: () => { setActive(ctx.item); setView("read"); } },
          { type: "separator" },
          { label: "删除长难句", danger: true, onClick: () => removeSentence(ctx.item) },
        ] : []}
      />
      <div className="tw-sentence-tab-head">
        <strong>长难句</strong>
        <span className="tw-ed-tip">成分拆解 + AI 翻译 + 英译中练习</span>
        <div className="tw-sentence-viewtoggle" role="group" aria-label="阅读或练习">
          <button type="button" className={`tw-sentence-viewbtn ${view === "read" ? "is-on" : ""}`} aria-pressed={view === "read"} onClick={() => setView("read")}>阅读</button>
          <button type="button" className={`tw-sentence-viewbtn ${view === "practice" ? "is-on" : ""}`} aria-pressed={view === "practice"} onClick={() => setView("practice")}>练习</button>
        </div>
      </div>

      {view === "practice" ? (
        <SentencePractice items={items} onExit={() => setView("read")} onPracticed={markPracticed} />
      ) : (
        <>
          <div className="tw-sentence-filters">
            <div role="group" aria-label="长难句筛选">
              {[{ id: "all", label: `全部 ${items.length}` }, { id: "todo", label: "未练" }, { id: "done", label: "练过" }].map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={`tw-sentence-filter ${filter === option.id ? "is-on" : ""}`}
                  aria-pressed={filter === option.id}
                  onClick={() => setFilter(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <label className="tw-sentence-sort">
              排序
              <select value={sortBy} onChange={(event) => setSortBy(event.target.value)} aria-label="长难句排序">
                <option value="practice">练得最多</option>
                <option value="recent">最近标记</option>
              </select>
            </label>
          </div>
          <div className="tw-sentence-tab-body">
            {!loading && !items.length ? (
              <PaneEmpty
                icon="quote"
                title="还没有长难句"
                description="在阅读里选中句子并标记为「长难句」，之后就会出现在这里。"
              />
            ) : (
              <>
                <div className="tw-sentence-list">
                  {loading ? <div className="tw-hint">加载中…</div> : null}
                  {visible.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`tw-sentence-item ${active?.id === item.id ? "is-on" : ""}`}
                      aria-pressed={active?.id === item.id}
                      onClick={() => open(item)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setCtx({ x: event.clientX, y: event.clientY, item });
                      }}
                    >
                      <span className="tw-sentence-item-text">{String(item.text || "").slice(0, 90)}</span>
                      <span className="tw-sentence-item-meta">{item.paperTitle || ""} · {item.practiceCount ? `练过 ${item.practiceCount} 次` : "未练习"}</span>
                    </button>
                  ))}
                  {!loading && items.length && !visible.length ? (
                    <div className="tw-hint">当前筛选下没有长难句，切回「全部」看看。</div>
                  ) : null}
                </div>
                <div className="tw-sentence-practice">
                  {active ? (
                    <>
                      <p className="tw-sentence-en">{active.text}</p>
                      <SentenceBreakdown
                        text={active.text}
                        autoRun
                        sentenceId={active.id}
                        zhManual={active.zhManual}
                        parseZh={active.parseZh}
                      />
                      <div className="tw-ed-tip">译文已在上方「AI 翻译」步保存。想英译中并让 AI 评分，点右上角切到「练习」。</div>
                    </>
                  ) : (
                    <PaneEmpty
                      icon="quote"
                      title="选择一条长难句开始"
                      description="左侧点选长难句查看成分拆解与「AI 翻译」；右键可删除并解除阅读标记。"
                    />
                  )}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** 长难句练习：逐句英译中。选中句子片段可标注语法成分（复用勾画交互、多色区分，仅辅助阅读、不参与评分），右键标记可改分类或删除，整句中文交 AI 评分。 */
const SENTENCE_ROLES = [
  { key: "subject", label: "主语" },
  { key: "verb", label: "谓语" },
  { key: "object", label: "宾语" },
  { key: "predicate", label: "表语" },
  { key: "attributive", label: "定语" },
  { key: "adverbial", label: "状语" },
  { key: "clause", label: "从句" },
  { key: "parenthesis", label: "插入语" },
];

function SentencePractice({ items = [], onExit, onPracticed }) {
  const list = useMemo(() => items.filter((item) => String(item.text || "").trim()), [items]);
  const total = list.length;
  const [idx, setIdx] = useState(0);
  const [draft, setDraft] = useState("");
  const [grade, setGrade] = useState(null);
  const [grading, setGrading] = useState(false);
  const [marks, setMarks] = useState([]);
  const [selBar, setSelBar] = useState(null);
  const [roleCtx, setRoleCtx] = useState(null);
  const [scores, setScores] = useState([]);
  const done = total > 0 && idx >= total;
  const current = list[idx] || null;

  useEffect(() => {
    setDraft("");
    setGrade(null);
    setMarks([]);
    setSelBar(null);
    setRoleCtx(null);
  }, [idx]);

  const renderSentence = (text) => {
    const value = String(text || "");
    if (!marks.length) return value;
    const ranges = [];
    marks.forEach((mark) => {
      const start = value.indexOf(mark.text);
      if (start < 0) return;
      ranges.push({ start, end: start + mark.text.length, role: mark.role, text: mark.text });
    });
    ranges.sort((a, b) => a.start - b.start || b.end - a.end);
    const nodes = [];
    let position = 0;
    ranges.forEach((range) => {
      if (range.start < position) return;
      if (range.start > position) nodes.push(value.slice(position, range.start));
      nodes.push(
        <span
          key={`${range.start}-${range.end}`}
          className={`paper-block-hl is-${range.role} sb-practice-mark`}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setRoleCtx({ x: event.clientX, y: event.clientY, text: range.text });
          }}
        >
          {value.slice(range.start, range.end)}
        </span>,
      );
      position = range.end;
    });
    if (position < value.length) nodes.push(value.slice(position));
    return nodes;
  };

  const addMark = (text, role) => {
    const value = String(text || "").trim();
    if (!value) return;
    setMarks((prev) => {
      const next = prev.filter((mark) => mark.text !== value);
      next.push({ text: value, role });
      return next;
    });
    setSelBar(null);
    window.getSelection?.()?.removeAllRanges?.();
  };

  const changeRole = (text, role) => {
    setMarks((prev) => prev.map((mark) => (mark.text === text ? { ...mark, role } : mark)));
  };

  const handleSelection = () => {
    if (!current) return;
    const selection = typeof window !== "undefined" ? window.getSelection?.() : null;
    const value = selection?.toString?.().trim() || "";
    if (!value || !String(current.text || "").includes(value)) { setSelBar(null); return; }
    const range = selection.rangeCount ? selection.getRangeAt(0) : null;
    const rect = range?.getBoundingClientRect?.();
    setSelBar({
      text: value,
      x: rect ? rect.left + rect.width / 2 : window.innerWidth / 2,
      y: rect ? rect.top : 160,
    });
  };

  const submit = async () => {
    if (!current || !draft.trim() || grading) return;
    setGrading(true);
    setGrade(null);
    try {
      const raw = await api()?.paper?.sentenceGrade?.({ sentenceId: current.id, userZh: draft.trim() });
      const data = raw?.data ?? raw;
      if (data?.ok === false) {
        setGrade({ error: data.message || "评分失败" });
      } else {
        setGrade(data);
        setScores((prev) => [...prev.filter((entry) => entry.id !== current.id), { id: current.id, score: Number(data?.score) || 0 }]);
        onPracticed?.(current.id);
      }
    } catch (error) {
      setGrade({ error: error?.message || "评分失败" });
    } finally {
      setGrading(false);
    }
  };

  if (!total) {
    return (
      <div className="tw-sentence-practice-page">
        <PaneEmpty icon="quote" title="还没有可练习的长难句" description="先在阅读里标记长难句，再回来练习。" />
        <div className="tw-sentence-practice-foot">
          <button type="button" className="tw-btn tw-btn-ghost" onClick={onExit}>返回阅读</button>
        </div>
      </div>
    );
  }

  if (done) {
    const average = scores.length ? Math.round(scores.reduce((sum, entry) => sum + entry.score, 0) / scores.length) : 0;
    return (
      <div className="tw-sentence-practice-page">
        <div className="tw-sentence-done">
          <div className="tw-sentence-done-score"><strong>{average}</strong><span>平均分</span></div>
          <h3>练习完成</h3>
          <p>你完成了 {scores.length} / {total} 句的英译中练习。</p>
          <div className="tw-sentence-practice-foot">
            <button type="button" className="tw-btn tw-btn-ghost" onClick={() => { setIdx(0); setScores([]); }}>再练一遍</button>
            <button type="button" className="tw-btn tw-btn-primary" onClick={onExit}>返回阅读</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="tw-sentence-practice-page">
      <ContextMenu
        open={Boolean(roleCtx)}
        x={roleCtx?.x}
        y={roleCtx?.y}
        onClose={() => setRoleCtx(null)}
        items={roleCtx ? [
          ...SENTENCE_ROLES.map((role) => ({ label: `标为${role.label}`, onClick: () => changeRole(roleCtx.text, role.key) })),
          { type: "separator" },
          { label: "删除标记", danger: true, onClick: () => setMarks((prev) => prev.filter((mark) => mark.text !== roleCtx.text)) },
        ] : []}
      />
      {selBar ? (
        <div
          className="paper-selbar"
          style={{ position: "fixed", left: Math.max(180, Math.min(window.innerWidth - 180, selBar.x)), top: Math.max(8, selBar.y - 44), zIndex: 12000 }}
          onMouseDown={(event) => event.preventDefault()}
          role="toolbar"
          aria-label="标注语法成分"
        >
          <span className="paper-selbar-label">标为</span>
          {SENTENCE_ROLES.map((role) => (
            <button key={role.key} type="button" onClick={() => addMark(selBar.text, role.key)}>{role.label}</button>
          ))}
        </div>
      ) : null}

      <div className="tw-sentence-practice-head">
        <span>第 {idx + 1} / {total} 句</span>
        <div className="tw-sentence-progress"><span style={{ width: `${Math.round((idx / total) * 100)}%` }} /></div>
        <button type="button" className="tw-btn tw-btn-ghost" onClick={onExit}>退出练习</button>
      </div>

      <p className="tw-sentence-en" onMouseUp={handleSelection}>{renderSentence(current.text)}</p>
      <p className="tw-ed-tip">{current.paperTitle ? `${current.paperTitle} · ` : ""}选中句子片段 → 在浮条里选语法成分标注（仅辅助阅读，不参与评分）；右键标记可改分类或删除。</p>

      <div className="tw-sentence-answer">
        <textarea
          className="tw-input sb-practice-input"
          rows={3}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="写下这句的整句中文翻译（Ctrl + Enter 提交）"
          aria-label="中文翻译"
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setDraft("");
              setGrade(null);
            }
          }}
        />
        <div className="tw-sentence-actions">
          <button type="button" className="tw-btn tw-btn-primary" disabled={grading || !draft.trim()} onClick={submit}>{grading ? "评分中…" : "AI 评分"}</button>
          <span className="tw-ed-tip">Ctrl + Enter 提交 · Esc 清空</span>
          <button type="button" className="tw-btn tw-btn-ghost" disabled={grading || !draft.trim()} onClick={() => { setDraft(""); setGrade(null); }}>清空重写</button>
        </div>
      </div>

      {grade ? (grade.error
        ? <div className="tw-hint tw-hint-warn">{grade.error}</div>
        : (
          <div className={`tw-grade ${grade.score >= 85 ? "is-good" : grade.score >= 65 ? "is-warn" : "is-bad"}`} role="status">
            <div className="tw-grade-score"><strong>{grade.score}</strong><span>分</span></div>
            <div className="tw-grade-body">
              <p className="tw-grade-comment">{grade.comment || "AI 没有给出点评，对照成分拆解自查一遍。"}</p>
            </div>
          </div>
        )) : null}

      <div className="tw-sentence-practice-foot">
        <button type="button" className="tw-btn tw-btn-ghost" disabled={idx === 0} onClick={() => setIdx((n) => Math.max(0, n - 1))}>上一句</button>
        <button type="button" className="tw-btn tw-btn-primary" disabled={!grade || Boolean(grade.error)} onClick={() => setIdx((n) => Math.min(total, n + 1))}>
          {idx + 1 >= total ? "完成练习" : "下一句"}
        </button>
      </div>
    </div>
  );
}

function MatchPane({ items = [], loading = false, onAnswered, onExit }) {
  const [idx, setIdx] = useState(0);
  const [selected, setSelected] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [correctCount, setCorrectCount] = useState(0);
  const [busy, setBusy] = useState(false);
  // 音效开关：与「观看单词」共用同一偏好（openexam:view:sound），默认开启
  const [soundOn, setSoundOn] = useState(() => { try { return window.localStorage.getItem("openexam:view:sound") !== "0"; } catch { return true; } });
  const soundRef = useRef(true);
  soundRef.current = soundOn;
  const toggleSound = () => setSoundOn((prev) => {
    const next = !prev;
    try { window.localStorage.setItem("openexam:view:sound", next ? "1" : "0"); } catch { /* 忽略 */ }
    if (next) primeAudio();
    return next;
  });
  const current = items[idx] || null;
  const finished = !current && items.length > 0;

  // W7 ⑥ - AI 换干扰项：把当前题的选项替换成 AI 生成的似是而非错误项 + 正确答案
  const [aiOptions, setAiOptions] = useState({});
  const activeOptions = current ? (aiOptions[current.cardId] || current.options) : [];
  const distractorTask = useAiTask(async ({ requestId, settings }) => {
    const raw = await api().paper.aiDistractors({
      word: current?.word, zh: current?.hintZh, direction: current?.direction, requestId, settings,
    });
    const data = raw?.data ?? raw;
    if (data?.ok === false) return data;
    const wrong = Array.isArray(data?.options) ? data.options : [];
    if (wrong.length < 2) return { ok: false, code: "E-MATCH-AI-EMPTY", message: "AI 未给出足够干扰项" };
    const merged = [current.answerText, ...wrong.filter((value) => value && value !== current.answerText)];
    for (let i = merged.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [merged[i], merged[j]] = [merged[j], merged[i]];
    }
    setAiOptions((prev) => ({ ...prev, [current.cardId]: merged }));
    return { ok: true };
  });

  const choose = async (option) => {
    if (revealed || busy || !current) return;
    const correct = option === current.answerText;
    if (soundRef.current) { primeAudio(); playKey(); }
    setSelected(option);
    setRevealed(true);
    if (correct) setCorrectCount((n) => n + 1);
    if (soundRef.current) { if (correct) playLevelUp(); else playError(); }
    setBusy(true);
    try {
      // 用选项是否正确决定判分：答对传正确文本，答错传哨兵串，确保错词本/FSRS 记录准确
      await api()?.submitReview?.({
        cardId: current.cardId,
        userAnswer: correct ? current.answerText : "\u0000__wrong__",
        expectedAnswer: current.answerText,
        questionType: "quiz",
        singleStage: true,
        firstTry: correct,
        durationMs: 0,
        countWrong: true,
      });
      onAnswered?.();
    } catch { /* 记录失败不打断匹配练习 */ }
    finally { setBusy(false); }
  };

  const next = () => {
    setSelected("");
    setRevealed(false);
    setIdx((n) => Math.min(items.length, n + 1));
  };

  // 键盘：数字键 1-4 选择选项；作答后 Enter / → 进入下一题
  useEffect(() => {
    const onKey = (event) => {
      if (!current) return;
      if (event.key >= "1" && event.key <= "4") {
        const opt = activeOptions[Number(event.key) - 1];
        if (opt && !revealed) { event.preventDefault(); choose(opt); }
      } else if ((event.key === "Enter" || event.key === "ArrowRight") && revealed) {
        event.preventDefault();
        next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [idx, revealed, current, aiOptions]);

  // 中英匹配：每进入一题自动朗读该单词（尊重全局音效开关）；离开时停止
  useEffect(() => {
    if (!current?.word) return undefined;
    if (!soundRef.current) return undefined;
    const timer = window.setTimeout(() => speakText(current.word), 320);
    return () => window.clearTimeout(timer);
  }, [current?.cardId]);
  useEffect(() => () => stopSpeaking(), []);

  if (loading) {
    return <div className="tw-pane tw-pane-empty"><strong>正在生成匹配题…</strong></div>;
  }
  if (!items.length) {
    return (
      <div className="tw-pane tw-pane-empty">
        <strong>暂无可用生词</strong>
        <span>先去「观看单词」学一些生词，或用「导入」补充词库。</span>
        <button type="button" className="tw-btn" onClick={onExit}>返回学习复习</button>
      </div>
    );
  }

  if (finished) {
    return (
      <div className="tw-pane tw-pane-empty">
        <strong>中英匹配完成</strong>
        <span>{`共 ${items.length} 题，答对 ${correctCount} 题（${Math.round((correctCount / items.length) * 100)}%）。`}</span>
        <button type="button" className="tw-btn" onClick={onExit}>返回学习复习</button>
      </div>
    );
  }

  return (
    <div className="tw-pane tw-quiz-setup">
      <div className="tw-quiz-setup-card">
        <header className="tw-qs-head">
          <h2>生词 · 中英匹配</h2>
          <p>第 {idx + 1} / {items.length} 题 · 剩余 {items.length - idx} 题 · 已答对 {correctCount} 题。选项都是形近易混词，可用数字键 1-4 选择。</p>
        </header>
        <section className="tw-qs-section">
          <div className="tw-qs-label">{current.promptLabel}<span>{current.direction === "en2zh" ? "看英文选释义" : "看释义选英文"}</span></div>
          <div style={{ fontSize: 26, fontWeight: 700, color: "var(--text)", padding: "18px 16px", borderRadius: 12, background: "var(--surface-soft)", textAlign: "center", marginBottom: 14 }}>
            {current.prompt}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <button
              type="button"
              className="tw-btn tw-btn-ghost tw-btn-sm"
              onClick={() => distractorTask.run()}
              disabled={revealed || distractorTask.state.status === "running"}
              title="让 AI 生成一批更难的干扰项（失败保留原选项）"
            >
              {distractorTask.state.status === "running" ? "AI 生成中…" : "AI 换干扰项"}
            </button>
            <button
              type="button"
              className="tw-btn tw-btn-ghost tw-btn-sm"
              onClick={toggleSound}
              aria-pressed={soundOn}
              title="音效开关"
            >
              <Icon name={soundOn ? "bell" : "bell-off"} size={14} />
              <span>{soundOn ? "音效开" : "音效关"}</span>
            </button>
            <button
              type="button"
              className="tw-btn tw-btn-ghost tw-btn-sm"
              onClick={() => speakText(current.word)}
              title="朗读该单词"
              aria-label="朗读该单词"
            >
              <Icon name="volume" size={14} />
              <span>朗读单词</span>
            </button>
          </div>
          <AiTaskStatus task={distractorTask} label="换干扰项" compact />
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {activeOptions.map((option, oi) => {
              const isCorrect = option === current.answerText;
              const isChosen = option === selected;
              let border = "var(--line)";
              let background = "var(--surface-soft)";
              if (revealed && isCorrect) { border = "var(--success, #16a34a)"; background = "var(--success-soft, rgba(22,163,74,.12))"; }
              else if (revealed && isChosen && !isCorrect) { border = "var(--danger)"; background = "var(--danger-soft)"; }
              return (
                <button
                  key={option}
                  type="button"
                  disabled={revealed}
                  onClick={() => choose(option)}
                  style={{ textAlign: "left", padding: "12px 14px", borderRadius: 10, border: `1px solid ${border}`, background, color: "var(--text)", fontSize: 15, cursor: revealed ? "default" : "pointer" }}
                >
                  <b style={{ marginRight: 8, color: "var(--muted)" }}>{oi + 1}</b>
                  {option}
                </button>
              );
            })}
          </div>
        </section>
        <div className="tw-qs-actions">
          {revealed ? (
            <button type="button" className="tw-btn tw-btn-primary" onClick={next}>
              {idx + 1 >= items.length ? "查看结果" : "下一题"}
            </button>
          ) : <span className="tw-qs-foot-hint">选择一个你认为正确的选项</span>}
        </div>
      </div>
    </div>
  );
}

/**
 * 可自由输入的数字框：允许清空后逐位输入，失焦时收敛到 [min,max]。
 * 避免受控 <input type="number"> 逐键夹取（想让数字变大时被弹回）导致“无法输入”的手感。
 */
function QtyInput({ value, min = 0, max = 200, onChange, disabled = false, className = "", style = undefined }) {
  const [text, setText] = useState(() => String(Number(value) || 0));
  const lastRef = useRef(Number(value) || 0);
  useEffect(() => {
    const v = Number(value) || 0;
    if (v !== lastRef.current) { lastRef.current = v; setText(String(v)); }
  }, [value]);
  const clamp = (raw) => {
    if (raw === "") return min;
    return Math.max(min, Math.min(max, Math.floor(Number(raw))));
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      className={className}
      style={style}
      value={text}
      disabled={disabled}
      onChange={(event) => {
        const raw = event.target.value.replace(/[^\d]/g, "").slice(0, 4);
        setText(raw);
        const next = clamp(raw);
        lastRef.current = next;
        onChange?.(next);
      }}
      onBlur={() => {
        const next = clamp(text);
        setText(String(next));
        lastRef.current = next;
        onChange?.(next);
      }}
    />
  );
}

function StudyReviewPane({ stats, queue = [], loading = false, wrongCount = 0, onStartReview, nextDue = null, defaultWriting = 10, defaultReading = 10, onMasterWord, writingAvailable = 0, readingAvailable = 0 }) {
  const reviewedToday = Number(stats?.reviewedToday ?? stats?.reviewedQuestions) || 0;
  const mastered = Number(stats?.masteredCount) || 0;
  // 到期 / 新词数量以「实际复习队列」为准，保证与总数一致（避免出现整库新词数 4233 这类误导）
  const qDue = queue.filter((card) => card.queueKind === "due").length;
  const qNew = queue.filter((card) => card.queueKind !== "due").length;
  const hasQueue = queue.length > 0;
  const due = hasQueue ? qDue : (Number(stats?.dueCount) || 0);
  const fresh = hasQueue ? qNew : 0;
  const planned = Math.max(1, due + fresh);
  const progress = Math.min(100, Math.round((reviewedToday / planned) * 100));
  const total = hasQueue ? queue.length : (due + fresh);
  // 复习设置：写作词汇（默写）与阅读词汇（中英匹配）各自数量，一次会话两段式完成
  const wMax = Math.max(0, Number(writingAvailable) || 0);
  const rMax = Math.max(0, Number(readingAvailable) || 0);
  const [wCount, setWCount] = useState(() => Math.min(Math.max(0, Number(defaultWriting) || 0), wMax));
  const [rCount, setRCount] = useState(() => Math.min(Math.max(0, Number(defaultReading) || 0), rMax));
  useEffect(() => { setWCount((value) => Math.min(Math.max(0, value), wMax)); }, [wMax]);
  useEffect(() => { setRCount((value) => Math.min(Math.max(0, value), rMax)); }, [rMax]);
  const [ctx, setCtx] = useState(null);
  const plannedCount = wCount + rCount;
  const canStart = !loading && plannedCount > 0 && (wMax > 0 || rMax > 0);
  // 复习队列预览必须和「实际会测的内容」一致：写作段(wCount) 在前、阅读段(rCount) 在后。
  // 这样把「写作词汇」设为 0 时，右侧不会再显示词组/写作词，只显示将要做的阅读词。
  const isWritingCard = (card) => {
    const c = resolveQueueCategory(card);
    return c === "writing" || c === "phrase";
  };
  const writingPool = queue.filter(isWritingCard);
  const readingPool = queue.filter((card) => !isWritingCard(card));
  const preview = [...writingPool.slice(0, wCount), ...readingPool.slice(0, rCount)];

  return (
    <div className="tw-pane tw-quiz-setup tw-learn-setup">
      <div className="tw-quiz-setup-card tw-learn-card">
        <header className="tw-qs-head tw-learn-head">
          <div>
            <h2>开始复习</h2>
            <p>今天到期 {due} 词、新词 {fresh} 词；已复习 {reviewedToday} 词，完成 {progress}%。</p>
            <p className="tw-qs-next-due">
              {`写作词汇 ${wMax} · 阅读词汇 ${rMax}${due === 0 && nextDue ? ` · 下次复习约在 ${formatDue(nextDue)}` : ""}`}
            </p>
          </div>
          <div className="tw-learn-count">
            <b>{total}</b>
            <span>可复习 · 到期 {due} · 新词 {fresh}</span>
          </div>
        </header>

        <div className="tw-learn-grid">
          <section className="tw-learn-col">
            <div className="tw-qs-label">复习设置<span>写作词默写 · 阅读词中英匹配</span></div>
            <div className="tw-learn-fields">
              <label className="tw-learn-field">
                <span>写作词汇默写（词组+写作词汇，共 {wMax}）</span>
                <QtyInput value={wCount} min={0} max={wMax} disabled={!wMax} onChange={setWCount} />
              </label>
              <label className="tw-learn-field">
                <span>阅读词汇中英匹配（生词，共 {rMax}）</span>
                <QtyInput value={rCount} min={0} max={rMax} disabled={!rMax} onChange={setRCount} />
              </label>
            </div>
            <button type="button" className="tw-btn tw-btn-primary tw-learn-start" disabled={!canStart} onClick={() => onStartReview?.(wCount, rCount)}>
              {loading ? "正在读取队列…" : `开始复习（写作 ${wCount} · 阅读 ${rCount}）`}
            </button>
            <p className="tw-review-batch-hint">
              {`本轮先默写 ${wCount} 个写作词汇，再做 ${rCount} 个阅读词汇中英匹配；两段都完成后本轮结束。`}
            </p>
          </section>

          <section className="tw-learn-col tw-learn-preview">
            <div className="tw-qs-label">复习队列<span>来自 FSRS 调度，到期优先 · 右键可标熟</span></div>
            <ContextMenu
              open={Boolean(ctx)}
              x={ctx?.x}
              y={ctx?.y}
              onClose={() => setCtx(null)}
              items={ctx ? [
                { label: "标为熟词（不再进入学习与复习）", danger: true, onClick: () => onMasterWord?.(ctx.card) },
              ] : []}
            />
            {preview.length ? (
              <ul className="tw-weak-list">
                {preview.map((card) => {
                  const qCat = resolveQueueCategory(card);
                  const qLabel = QUEUE_CAT_LABEL[qCat] || "生词";
                  return (
                    <li
                      key={card.id}
                      className="tw-weak-item"
                      title="右键可标为熟词"
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setCtx({ x: event.clientX, y: event.clientY, card });
                      }}
                    >
                      <div className="tw-weak-row">
                        <span className="tw-weak-en">{card.focus_en || "（词条）"}</span>
                        <span className={`tw-weak-badge is-cat-${qCat}`} title={`分类：${qLabel}`}>{qLabel}</span>
                      </div>
                      {card.hint_zh ? <span className="tw-weak-zh">{card.hint_zh}</span> : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="tw-weak-empty">
                {loading ? "正在读取…" : (nextDue ? `本批已全部完成，下一批约在 ${formatDue(nextDue)} 到期，可稍后回来继续。` : "当前没有待复习的卡片，去「观看单词」学习新词吧。")}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/**
 * 学习设置面板：选词库 + 学习数量(N 词)，进入「跟打这 N 个 → 可反复巩固 → 去小测」。
 * 只有数量、没有批数/轮数：这 N 个词可反复「再来一遍」直到自信，去小测完成即本次学习结束。
 * 学习队列由外层按「跟打次数」升序提供（低次数优先 = 薄弱词优先），熟悉词不参与。
 */
function LearnPane({ decks = [], deckId = "", onDeckChange, batchSize = 10, onBatchSizeChange, poolCount = 0, typingFresh = 0, previewWords = [], onStart, onMasterWord, loading = false }) {
  const [ctx, setCtx] = useState(null);
  const words = Array.isArray(previewWords) ? previewWords.slice(0, Math.max(1, Number(batchSize) || 7)) : [];
  return (
    <div className="tw-pane tw-quiz-setup tw-learn-setup">
      <div className="tw-quiz-setup-card tw-learn-card">
        <header className="tw-qs-head tw-learn-head">
          <div>
            <h2>开始学习</h2>
            <p>队列按「跟打次数」从低到高排列，次数越少越靠前——先练最薄弱的词；已标熟的词不参与。</p>
          </div>
          <div className="tw-learn-count">
            <b>{poolCount}</b>
            <span>可学词 · 未跟打 {typingFresh}</span>
          </div>
        </header>

        <div className="tw-learn-grid">
          <section className="tw-learn-col">
            <div className="tw-qs-label">学习设置<span>自定义词库与数量</span></div>
            <div className="tw-learn-fields">
              <label className="tw-learn-field">
                <span>词库</span>
                <select value={deckId} onChange={(event) => onDeckChange?.(event.target.value)}>
                  <option value="">全部词库</option>
                  {decks.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <label className="tw-learn-field">
                <span>学习数量（词）</span>
                <QtyInput value={batchSize} min={1} max={200} onChange={(n) => onBatchSizeChange?.(n)} />
              </label>
            </div>
            <button type="button" className="tw-btn tw-btn-primary tw-learn-start" disabled={loading || !poolCount} onClick={() => onStart?.()}>
              {loading ? "正在读取…" : `开始学习（${batchSize} 词）→`}
            </button>
            <p className="tw-review-batch-hint">
              {`跟打完这 ${batchSize} 词后，可反复「再来一遍」继续巩固这同一批，直到有把握再「去小测」；小测完成即本次学习结束，未答对的词进入错题本。`}
            </p>
          </section>

          <section className="tw-learn-col tw-learn-preview">
            <div className="tw-qs-label">本批薄弱词<span>跟打次数少优先 · 右键可标熟</span></div>
            <ContextMenu
              open={Boolean(ctx)}
              x={ctx?.x}
              y={ctx?.y}
              onClose={() => setCtx(null)}
              items={ctx ? [
                { label: "标为熟词（不再进入学习与复习）", danger: true, onClick: () => onMasterWord?.(ctx.item) },
              ] : []}
            />
            {words.length ? (
              <ul className="tw-weak-list">
                {words.map((item) => (
                  <li
                    key={item.id}
                    className="tw-weak-item"
                    title="右键可标为熟词"
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setCtx({ x: event.clientX, y: event.clientY, item });
                    }}
                  >
                    <div className="tw-weak-row">
                      <span className="tw-weak-en">{item.focusEn || item.focus_en || item.displayEn || item.display_en || item.answerEn || item.answer_en || "（词条）"}</span>
                      <span className={`tw-weak-badge${(Number(item.typingCount ?? item.typing_count) || 0) === 0 ? " is-new" : ""}`}>跟打 {Number(item.typingCount ?? item.typing_count) || 0} 次</span>
                    </div>
                    <span className="tw-weak-zh">{item.hintZh || item.hint_zh || item.promptZh || item.prompt_zh || ""}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="tw-weak-empty">{loading ? "正在读取词库…" : "该词库暂无可学习的词"}</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default function TranslationReview({ entry }) {
  const [mode, setMode] = useState(entry?.mode || "view");
  // 导入不再是独立 tab：在「词库」页内以浮层方式打开
  const [libraryImportOpen, setLibraryImportOpen] = useState(false);
  // 从今日待办等外部入口进来：按入口模式切页（同一模式重复点击也要生效，故看 at）
  useEffect(() => {
    if (!entry?.mode) return;
    setMode(entry.mode);
  }, [entry?.at, entry?.mode]);
  const [keymap, setKeymap] = useState(loadKeymap);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [prefs, setPrefs] = useState(loadPrefs);
  const prefsRef = useRef(prefs);
  useEffect(() => { prefsRef.current = prefs; }, [prefs]);
  const updatePref = (patch) => setPrefs((prev) => { const next = { ...prev, ...patch }; savePrefs(next); return next; });
  const [recording, setRecording] = useState("");
  useEffect(() => {
    if (!recording) return undefined;
    const handler = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const binding = { key: event.key, shift: Boolean(event.shiftKey), ctrl: Boolean(event.ctrlKey), alt: Boolean(event.altKey) };
      setKeymap((prev) => {
        const next = { ...prev, [recording]: binding };
        saveKeymap(next);
        return next;
      });
      setRecording("");
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [recording]);
  const [stats, setStats] = useState(null);
  const [decks, setDecks] = useState([]);
  // 复习页顶部的写作/阅读词汇可用量：随 getQueue 的 counts 一起返回，
  // 不再额外跑一次「整库 coverage」统计（旧实现每次进入复习都要全表扫描，是明显的性能负担）。
  const [vocabCounts, setVocabCounts] = useState({ writing: 0, reading: 0 });
  const [tags, setTags] = useState([]);
  const [queue, setQueue] = useState([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [nextDue, setNextDue] = useState(null);
  const [cards, setCards] = useState([]);
  const [cardsLoading, setCardsLoading] = useState(false);
  const [browseTotal, setBrowseTotal] = useState(0);
  // 当前已加载窗口在「全部结果」里的起始下标：随机跳转到大列表深处时用它换算全局位置
  const [browseOffset, setBrowseOffset] = useState(0);
  const [browseMoreBusy, setBrowseMoreBusy] = useState(false);
  const browseQueryRef = useRef("");
  const browseSearchTimer = useRef(0);
  const browseLimit = 200;
  const [deckId, setDeckId] = useState(() => readViewPositions().lastDeckId || "");
  const browseDeckRef = useRef(deckId || "all");
  const browseReqRef = useRef(0);
  const queueReqRef = useRef(0);
  const metaReqRef = useRef(0);
  const reviewBusyRef = useRef(false);
  const [viewIndex, setViewIndex] = useState(0);
  const [quizIndex, setQuizIndex] = useState(0);
  const [quizSession, setQuizSession] = useState(null);
  // 本轮小测的来源：setup=组卷小测 / review=学习复习队列 / wrong=错词本 / match=生词中英匹配
  const [quizKind, setQuizKind] = useState("setup");
  const [matchItems, setMatchItems] = useState(null);
  const [matchLoading, setMatchLoading] = useState(false);
  // 两段式复习：writing=写作词汇默写 / reading=阅读词汇中英匹配；pendingReadingCards 暂存待做匹配的阅读词
  const [reviewStage, setReviewStage] = useState(null);
  const [pendingReadingCards, setPendingReadingCards] = useState([]);
  const [quizStarting, setQuizStarting] = useState(false);
  const [quizSetupError, setQuizSetupError] = useState("");
  const [quizAvailable, setQuizAvailable] = useState(0);
  const [quizCoverage, setQuizCoverage] = useState(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState(null);
  const [paperJump, setPaperJump] = useState(null);
  const [onboardDismissed, setOnboardDismissed] = useState(() => {
    try { return window.localStorage.getItem("tw-onboarding-dismissed-v1") === "1"; } catch { return false; }
  });
  const [sampleBusy, setSampleBusy] = useState(false);
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));

  // 学习模式（学习/复习分开）：学习队列按「跟打次数」升序，只有数量、没有批数/轮数
  const [studySeg, setStudySeg] = useState("learn");
  const [learnDeckId, setLearnDeckId] = useState("");
  const [learnBatchSize, setLearnBatchSize] = useState(() => Math.min(50, Math.max(1, Number(DEFAULT_PREFS.reviewBatch) || 10)));
  const [learnPool, setLearnPool] = useState([]);
  const [learnCards, setLearnCards] = useState([]);
  const [learnDone, setLearnDone] = useState(() => new Set());
  const [learnPass, setLearnPass] = useState(1);
  const [learnLoading, setLearnLoading] = useState(false);

  // 统一错误态：字符串或 { message, code, suggestion, retry }
  const reportError = useCallback((input, retry = null) => {
    if (!input) { setError(null); return; }
    if (typeof input === "string") { setError({ message: input, code: "", suggestion: "", retry }); return; }
    setError({
      message: input.message || "操作失败",
      code: input.code || "",
      suggestion: input.suggestion || "",
      retry: retry || (typeof input.retry === "function" ? input.retry : null),
    });
  }, []);

  const dismissOnboard = useCallback(() => {
    setOnboardDismissed(true);
    try { window.localStorage.setItem("tw-onboarding-dismissed-v1", "1"); } catch { /* 忽略 */ }
  }, []);

  // W9-d：跟随系统网络状态，断网时给出明确离线说明（AI 不可用，本地功能正常）
  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => { window.removeEventListener("online", goOnline); window.removeEventListener("offline", goOffline); };
  }, []);

  const jumpToProvenance = useCallback((target) => {
    if (!target?.paperId) return;
    setPaperJump({ ...target, at: Date.now() });
    setMode("paper");
  }, []);

  const refreshMeta = useCallback(async () => {
    if (!api()) return;
    const reqId = ++metaReqRef.current;
    try {
      const [nextStats, nextDecks, nextTags] = await Promise.all([api().getStats(), api().listDecks(), api().listTags()]);
      // W9-f 防竞态：并发刷新只接受最后一次请求的结果，旧响应丢弃
      if (reqId !== metaReqRef.current) return;
      setStats(nextStats);
      setDecks(nextDecks || []);
      setTags(nextTags || []);
    } catch (err) {
      if (reqId === metaReqRef.current) reportError({ message: err?.message || "读取复习数据失败", code: err?.code }, () => refreshMeta());
    }
  }, [reportError]);

  const loadQueue = useCallback(async () => {
    if (!api()) return;
    const reqId = ++queueReqRef.current;
    setQueueLoading(true);
    reportError(null);
    try {
      // 每日新词目标参与队列抽样：设置里调整后立刻按新目标取新词
      const response = await api().getQueue({ newLimit: prefsRef.current.dailyNewGoal });
      // W9-f 防竞态：重复点击 / 重叠加载时，只保留最后一次的结果
      if (reqId !== queueReqRef.current) return;
      const rows = response?.cards || [];
      setQueue(rows);
      setNextDue(response?.nextDue || null);
      const counts = response?.counts;
      if (counts && Number.isFinite(counts.writingAvailable)) {
        setVocabCounts({ writing: Number(counts.writingAvailable) || 0, reading: Number(counts.readingAvailable) || 0 });
      }
      const saved = readQuizPosition();
      let nextIndex = 0;
      if (saved) {
        const found = rows.findIndex((item) => item.id === saved.cardId);
        if (found >= 0) {
          nextIndex = found;
        } else {
          const fallback = Number(saved.index);
          if (Number.isFinite(fallback)) nextIndex = Math.min(Math.max(0, fallback), Math.max(0, rows.length - 1));
        }
      }
      setQuizIndex(nextIndex);
    } catch (err) {
      if (reqId !== queueReqRef.current) return;
      reportError({ message: err?.message || "读取队列失败", code: err?.code }, () => loadQueue());
    } finally {
      if (reqId === queueReqRef.current) setQueueLoading(false);
    }
  }, [reportError]);

  const loadQuizAvailable = useCallback(async () => {
    try {
      const response = await api()?.quiz?.listTyped?.({});
      const data = response?.data ?? response;
      const ids = Array.isArray(data) ? data : (data?.ids || []);
      setQuizAvailable(ids.length);
    } catch { setQuizAvailable(0); }
    // 顺带取「有多少词条缺例句」——缺例句的卡不参与抽题，组卷页要说清楚
    try {
      const response = await api()?.quiz?.coverage?.({ scope: { sources: ['typed'] } });
      const data = response?.data ?? response;
      setQuizCoverage(data && typeof data === "object" ? data : null);
    } catch { setQuizCoverage(null); }
  }, []);

  const mapQuizItems = (sessionId, items) => (Array.isArray(items) ? items : []).map((item, idx) => ({
    id: item.cardId,
    focus_en: item.focus,
    answer_en: item.exampleText || item.focus,
    hint_zh: item.promptZh,
    // 例句中文（题面那句的译文），与 hint_zh 的「释义」分开存，界面上落在例句正下方
    prompt_zh: item.exampleZh || "",
    pron: item.pron || "",
    // 词组卡标记，供 QuizPane 判定「整条默写」而非例句挖空
    isPhrase: Boolean(item.phrase),
    example_match: item.blanked && Number.isFinite(item.blankStart) && Number.isFinite(item.blankEnd) && item.blankEnd > item.blankStart
      ? { anchors: [{ start: item.blankStart, end: item.blankEnd }] } : null,
    blanks: Array.isArray(item.blanks) && item.blanks.length ? item.blanks : null,
    __quizSessionId: sessionId || undefined,
    __quizIndex: idx,
  }));

  const startQuiz = useCallback(async (scope, count) => {
    if (!api()?.quiz) return;
    setQuizStarting(true);
    setQuizSetupError("");
    try {
      const response = await api().quiz.start({ scope, count, typedOnly: (scope.sources || []).includes("typed") });
      const data = response?.data ?? response;
      const items = Array.isArray(data?.items) ? data.items : [];
      if (!data || data.ok === false || !items.length) {
        setQuizSetupError((data && data.message) || "没有符合条件的词条");
        return;
      }
      const mapped = mapQuizItems(data.sessionId, items);
      setQueue(mapped);
      setQuizSession({ sessionId: data.sessionId, items: mapped });
      setQuizKind("setup");
      setMatchItems(null);
      setQuizIndex(0);
    } catch (err) {
      setQuizSetupError(err?.message || "组题失败");
    } finally {
      setQuizStarting(false);
    }
  }, []);

  useEffect(() => {
    if (mode !== "quiz" || quizSession || quizKind !== "setup") return undefined;
    let cancelled = false;
    (async () => {
      try {
        const response = await api()?.quiz?.resume?.();
        const data = response?.data ?? response;
        const session = data?.session;
        if (session && Array.isArray(session.items) && session.items.length) {
          const mapped = mapQuizItems(session.sessionId, session.items);
          if (cancelled) return;
          setQueue(mapped);
          setQuizSession({ sessionId: session.sessionId, items: mapped });
          setQuizIndex(Math.min(Number(session.index) || 0, session.items.length));
          return;
        }
      } catch { /* 忽略 */ }
      if (!cancelled) loadQuizAvailable();
    })();
    return () => { cancelled = true; };
  }, [mode, quizSession, quizKind, loadQuizAvailable]);

  useEffect(() => {
    if (mode !== "quiz" && quizSession) {
      api()?.quiz?.abandon?.({ sessionId: quizSession.sessionId });
      setQuizSession(null);
      setQueue([]);
      setQuizKind("setup");
      setMatchItems(null);
    }
  }, [mode]);

  const loadBrowse = useCallback(async (nextDeckId = "", options = {}) => {
    if (!api()) return;
    const keyword = options.keyword !== undefined ? options.keyword : browseQueryRef.current;
    const offset = Math.max(0, Number(options.offset) || 0);
    const append = Boolean(options.append);
    if (append) setBrowseMoreBusy(true);
    else setCardsLoading(true);
    reportError(null);
    const reqId = ++browseReqRef.current;
    try {
      const page = await api().listCardsPage({
        deckId: nextDeckId || undefined,
        keyword: keyword || undefined,
        limit: browseLimit,
        offset,
      });
      // 期间切换了词库/改了搜索词并发起新请求：丢弃这次过期响应，避免旧结果覆盖新内容
      if (reqId !== browseReqRef.current) return;
      const rows = page?.cards || [];
      const totalCount = Number(page?.total) || 0;
      setBrowseTotal(totalCount);
      if (append) {
        setCards((prev) => [...prev, ...rows]);
        return;
      }
      setCards(rows);
      browseDeckRef.current = nextDeckId || "all";
      setBrowseOffset(0);
      // 搜索时永远从第一条结果开始；否则恢复上次停留位置，并钳制在有效总数内，避免越界导致空白
      let nextIndex = 0;
      if (!keyword) {
        const saved = readViewPositions()[nextDeckId || "all"];
        if (saved) {
          const found = rows.findIndex((item) => item.id === saved.cardId);
          if (found >= 0) {
            nextIndex = found;
          } else {
            const fallback = Number(saved.index);
            if (Number.isFinite(fallback)) nextIndex = Math.max(0, Math.min(fallback, Math.max(0, totalCount - 1)));
          }
        }
      }
      setViewIndex(nextIndex);
    } catch (err) {
      if (reqId === browseReqRef.current) reportError({ message: err?.message || "读取词库失败", code: err?.code }, () => loadBrowse(nextDeckId));
    } finally {
      if (reqId === browseReqRef.current) {
        if (append) setBrowseMoreBusy(false);
        else setCardsLoading(false);
      }
    }
  }, [reportError]);

  // 跳转到「全部结果」里的任意全局下标：若目标不在当前已加载窗口内，就按页对齐只加载那一页，
  // 内存里始终只保留一页（browseLimit 张），既有全库随机能力又不牺牲性能。
  const goToGlobalIndex = useCallback((target) => {
    if (!api()) return;
    const total = browseTotal || cards.length;
    if (total <= 0) return;
    const goal = Math.max(0, Math.min(total - 1, Number(target) || 0));
    if (goal >= browseOffset && goal < browseOffset + cards.length) {
      setViewIndex(goal - browseOffset);
      return;
    }
    const pageStart = Math.floor(goal / browseLimit) * browseLimit;
    setCardsLoading(true);
    api().listCardsPage({ deckId: deckId || undefined, keyword: browseQueryRef.current || undefined, limit: browseLimit, offset: pageStart })
      .then((page) => {
        const rows = page?.cards || [];
        if (!rows.length) return;
        setBrowseTotal(Number(page?.total) || total);
        setCards(rows);
        browseDeckRef.current = deckId || "all";
        setBrowseOffset(pageStart);
        setViewIndex(Math.min(goal - pageStart, rows.length - 1));
      })
      .catch((err) => reportError({ message: err?.message || "跳转失败", code: err?.code }))
      .finally(() => setCardsLoading(false));
  }, [browseTotal, cards.length, browseOffset, deckId, reportError]);

  // 「随机一张」：在全部结果里等概率取一张，不再局限于已缓存的那一页
  const randomBrowse = useCallback(() => {
    const total = browseTotal || cards.length;
    if (total <= 1) return;
    goToGlobalIndex(Math.floor(Math.random() * total));
  }, [browseTotal, cards.length, goToGlobalIndex]);

  // 词库搜索走后端：4400 张卡的词库只加载前 200 张，纯前端过滤会搜不到后面的卡
  const onBrowseQuery = useCallback((value) => {
    setQuery(value);
    if (mode !== "view") return;
    browseQueryRef.current = value.trim();
    if (browseSearchTimer.current) clearTimeout(browseSearchTimer.current);
    browseSearchTimer.current = window.setTimeout(() => {
      loadBrowse(deckId, { keyword: browseQueryRef.current, offset: 0 });
    }, 260);
  }, [mode, deckId, loadBrowse]);

  useEffect(() => () => {
    if (browseSearchTimer.current) clearTimeout(browseSearchTimer.current);
  }, []);

  // 翻到已加载部分的末尾就自动补下一页，不必手动点「加载更多」
  useEffect(() => {
    if (mode !== "view" || cardsLoading || browseMoreBusy) return;
    if (!browseTotal || browseOffset + cards.length >= browseTotal) return;
    if (viewIndex < cards.length - 3) return;
    loadBrowse(deckId, { offset: browseOffset + cards.length, append: true });
  }, [mode, viewIndex, cards.length, browseTotal, browseOffset, cardsLoading, browseMoreBusy, deckId, loadBrowse]);

  useEffect(() => {
    if (mode !== "view" || !cards.length) return;
    // 仅当 viewIndex 已在已加载范围内才保存，且保存全局 index（含窗口偏移）；
    // 避免把「刚前进到尚未加载的下一页」钳成上一张（导致记忆停在 rose 等首屏最后一张）
    if (viewIndex < 0 || viewIndex >= cards.length) return;
    const card = cards[viewIndex];
    if (!card) return;
    const key = browseDeckRef.current || "all";
    if (key !== "all" && card.deck_id && card.deck_id !== key) return;
    writeViewPositions({ [key]: { cardId: card.id, index: browseOffset + viewIndex, updatedAt: Date.now() } });
  }, [mode, viewIndex, cards, browseOffset]);

  // 首屏从共享后端恢复「上次停留位置」（另一台设备看过的词库 / 卡片），实现跨端续读
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const remote = await api()?.getViewPosition?.();
        if (cancelled || !remote || typeof remote !== "object") return;
        if (!Object.keys(remote).length) return;
        const local = readViewPositions();
        const remoteAt = Number(remote.savedAt) || 0;
        const localAt = Number(local.savedAt) || 0;
        if (remoteAt <= localAt) return;
        const merged = { ...local, ...remote };
        try { window.localStorage.setItem(VIEW_POSITION_KEY, JSON.stringify(merged)); } catch { /* 忽略 */ }
        const nextDeck = merged.lastDeckId || "";
        setDeckId(nextDeck);
        browseDeckRef.current = nextDeck || "all";
        await loadBrowse(nextDeck);
      } catch { /* 忽略 */ }
    })();
    return () => { cancelled = true; };
    // 仅首屏恢复一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (mode !== "quiz" || queueLoading || !queue.length) return;
    const safeIndex = Math.min(Math.max(0, quizIndex), queue.length - 1);
    const card = queue[safeIndex];
    if (!card) return;
    writeQuizPosition({ cardId: card.id, index: safeIndex, updatedAt: Date.now() });
  }, [mode, quizIndex, queue, queueLoading]);

  // 只改本地列表与后端，不进撤销栈——供撤销本身复用，避免「撤销的撤销」滚雪球
  const applyStar = useCallback(async (card, starred) => {
    const response = await api().setStar({ cardId: card.id, starred });
    const value = Boolean(response?.starred ?? starred);
    const patch = (list) => list.map((item) => (item.id === card.id ? { ...item, starred: value } : item));
    setCards(patch);
    setQueue(patch);
    return value;
  }, []);

  const applyMastered = useCallback(async (card, mastered) => {
    const response = await api().setMastered({ cardId: card.id, mastered });
    const value = Boolean(response?.mastered ?? mastered);
    const primary = response?.primary || (value ? "mastered" : (card.primary_category === "mastered" ? "new" : card.primary_category));
    const patch = (list) => list.map((item) => (item.id === card.id ? { ...item, mastered: value, primary_category: primary } : item));
    setCards(patch);
    setQueue(patch);
    return value;
  }, []);

  const toggleStar = useCallback(async (card) => {
    if (!api() || !card?.id) return;
    const prev = Boolean(card.starred);
    try {
      const value = await applyStar(card, !prev);
      refreshMeta();
      undoBus.push({ label: prev ? "取消星标" : "星标", undo: () => { applyStar(card, prev); refreshMeta(); } });
      toastBus.success(value ? "已加入积累本" : "已取消星标", { actionLabel: "撤销", onAction: () => undoBus.undo() });
    } catch (err) {
      reportError(err?.message || "更新收藏失败", () => toggleStar(card));
    }
  }, [applyStar, refreshMeta, reportError]);

  const toggleMastered = useCallback(async (card) => {
    if (!api()?.setMastered || !card?.id) return;
    const prev = Boolean(card.mastered);
    const prevPrimary = card.primary_category;
    try {
      const value = await applyMastered(card, !prev);
      refreshMeta();
      undoBus.push({
        label: prev ? "取消标熟" : "标熟",
        undo: () => { applyMastered({ ...card, primary_category: prevPrimary }, prev); refreshMeta(); },
      });
      toastBus.success(value ? "已标为熟词（不再进入学习与复习）" : "已取消熟词", { actionLabel: "撤销", onAction: () => undoBus.undo() });
    } catch (err) {
      reportError(err?.message || "标记已熟失败", () => toggleMastered(card));
    }
  }, [applyMastered, refreshMeta, reportError]);

  // 学习批预览里右键「标熟」：置熟词后从本批移除（不再进入学习/复习），可撤销
  const markPoolMastered = useCallback(async (card) => {
    if (!api()?.setMastered || !card?.id) return;
    try {
      await applyMastered(card, true);
      setLearnPool((prev) => prev.filter((item) => item.id !== card.id));
      refreshMeta();
      undoBus.push({
        label: "标熟",
        undo: async () => {
          await applyMastered({ ...card, primary_category: card.primary_category === "mastered" ? "new" : card.primary_category }, false);
          setLearnPool((prev) => {
            if (prev.some((item) => item.id === card.id)) return prev;
            const next = [...prev, { ...card, mastered: false }];
            next.sort((a, b) => (Number(a.typingCount) || 0) - (Number(b.typingCount) || 0));
            return next;
          });
          refreshMeta();
        },
      });
      toastBus.success("已标为熟词，本批不再显示（不再进入学习与复习）", { actionLabel: "撤销", onAction: () => undoBus.undo() });
    } catch (err) {
      reportError(err?.message || "标记熟词失败", () => markPoolMastered(card));
    }
  }, [applyMastered, refreshMeta, reportError]);

  // 复习队列里右键「标熟」：置熟词后从本轮队列移除，可撤销
  const markQueueMastered = useCallback(async (card) => {
    if (!api()?.setMastered || !card?.id) return;
    try {
      await applyMastered(card, true);
      setQueue((prev) => prev.filter((item) => item.id !== card.id));
      refreshMeta();
      undoBus.push({
        label: "标熟",
        undo: async () => {
          await applyMastered({ ...card, primary_category: card.primary_category === "mastered" ? "new" : card.primary_category }, false);
          setQueue((prev) => (prev.some((item) => item.id === card.id) ? prev : [...prev, { ...card, mastered: false }]));
          refreshMeta();
        },
      });
      toastBus.success("已标为熟词，本轮不再显示（不再进入学习与复习）", { actionLabel: "撤销", onAction: () => undoBus.undo() });
    } catch (err) {
      reportError(err?.message || "标记熟词失败", () => markQueueMastered(card));
    }
  }, [applyMastered, refreshMeta, reportError]);

  useEffect(() => {
    refreshMeta();
    loadBrowse(deckId);
    // 首屏（多为「观看单词」）不再预取复习队列：进入「学习复习」时由 switchMode 触发 loadQueue，
    // 省掉一次「200 到期 + N 新词」的查询与卡片装饰，明显缩短英语插件首屏时间。
    if (mode === "review") loadQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshMeta, loadBrowse]);

  // 今日任务与学习看板同口径：到期 + 按每日新词目标取的新词，避免几千张新卡把进度压到 0%
  const planned = Math.max(1, (stats?.dueCount || 0) + Math.min(stats?.newCount || 0, Math.max(0, Number(prefs.dailyNewGoal) || 0)));
  const doneToday = stats?.reviewedQuestions ?? stats?.reviewedToday ?? 0;
  const progress = Math.min(100, Math.round((doneToday / planned) * 100));
  const isManage = mode === "library" || mode === "paper" || mode === "wrong" || mode === "stats";
  // 小测不显示右侧词组序列，避免被试前看到同组其他答案。
  const hideInspector = isManage || mode === "quiz" || mode === "sentence" || mode === "writing" || mode === "review" || mode === "learnShadow";

  // 方案A：学习复习同一个 tab 的进度条数据
  const reviewedToday = Number(stats?.reviewedToday ?? stats?.reviewedQuestions) || 0;
  const reviewDue = Number(stats?.dueCount) || 0;
  const reviewPlanned = Math.max(1, reviewDue + reviewedToday);
  const reviewProgress = Math.min(100, Math.round((reviewedToday / reviewPlanned) * 100));
  const learnTotalPool = learnPool.length;
  const learnTouched = learnPool.filter((item) => (Number(item.typingCount) || 0) > 0).length;
  const learnProgress = learnTotalPool ? Math.min(100, Math.round((learnTouched / learnTotalPool) * 100)) : 0;

  const wrongCount = stats?.wrongCount || 0;
  // W9-a：全新用户（一张卡都没有）且没关闭过引导时，展示上手引导卡
  const showOnboarding = !onboardDismissed && stats && (Number(stats.total) || 0) === 0;

  // —— 学习模式：按跟打次数升序取学习词，分批跟打 → 小测 ——
  const learnUsedRef = useRef(new Set());

  const loadLearnPool = useCallback(async (deck) => {
    if (!api()) return [];
    const page = await api().listCardsPage({ deckId: deck || undefined, limit: 2000, offset: 0 });
    const rows = (page?.cards || [])
      .filter((item) => !item.mastered && !item.isExtension)
      .sort((a, b) => (Number(a.typingCount) || 0) - (Number(b.typingCount) || 0));
    setLearnPool(rows);
    return rows;
  }, []);

  const handleLearnDeckChange = useCallback((value) => {
    setLearnDeckId(value);
    loadLearnPool(value).catch(() => { /* 读取失败时进入学习再兜底重试 */ });
  }, [loadLearnPool]);

  // 进入「学习复习」tab 时确保加载学习队列（供进度条与「开始学习」使用），不依赖导航调用路径
  useEffect(() => {
    if (mode === "review") {
      loadLearnPool(learnDeckId).catch(() => { /* 忽略 */ });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const beginLearnRound = useCallback(async () => {
    setLearnLoading(true);
    reportError(null);
    try {
      let pool = learnPool;
      if (!pool.length) pool = await loadLearnPool(learnDeckId);
      const per = Math.max(1, Number(learnBatchSize) || 10);
      const batch = pool.slice(0, per);
      if (!batch.length) { reportError("该词库暂无可学习的词"); return; }
      learnUsedRef.current = new Set(batch.map((card) => card.id));
      setLearnCards(batch);
      setLearnDone(new Set());
      setLearnPass(1);
      setViewIndex(0);
      setMode("learnShadow");
    } catch (err) {
      reportError({ message: err?.message || "开始学习失败", code: err?.code }, () => beginLearnRound());
    } finally {
      setLearnLoading(false);
    }
  }, [learnPool, learnDeckId, learnBatchSize, loadLearnPool, reportError]);

  // 再来一遍：继续巩固当前这 N 个词（重置本遍进度，从头再跟打一遍，遍数+1）
  const replayLearnPass = useCallback(() => {
    setLearnDone(new Set());
    setViewIndex(0);
    setLearnPass((pass) => pass + 1);
  }, []);

  const handleLearnCardGreen = useCallback((cardId) => {
    setLearnDone((prev) => {
      if (prev.has(cardId)) return prev;
      const next = new Set(prev);
      next.add(cardId);
      return next;
    });
  }, []);

  const goLearnQuiz = useCallback(() => {
    if (!learnCards.length) return;
    setQueue(learnCards);
    setQuizSession({ sessionId: null, items: learnCards });
    setQuizKind("learn");
    setMatchItems(null);
    setQuizIndex(0);
    setQuery("");
    setMode("quiz");
  }, [learnCards]);

  const switchMode = (next) => {
    if (mode === "quiz" && quizSession && next !== "quiz" && quizIndex < queue.length) {
      const leave = window.confirm?.("本轮小测还未完成，确定放弃并离开？") ?? false;
      if (!leave) return;
      if (quizSession.sessionId) api()?.quiz?.abandon?.({ sessionId: quizSession.sessionId });
      setQuizSession(null);
      setQueue([]);
    }
    setMode(next);
    setQuery("");
    reportError(null);
    if (next === "view") loadBrowse(deckId);
    if (next === "review") { loadQueue(); learnUsedRef.current = new Set(); loadLearnPool(learnDeckId).catch(() => { /* 学习进度兜底 */ }); }
    if (next === "library") refreshMeta();
  };

  // 两段式复习：先默写「写作词汇」（词组+写作词汇），再做「阅读词汇」（生词）中英匹配。
  // 一次「开始复习」把两段串起来；写作段数量为 0 时直接进入阅读匹配段。
  const beginReadingMatch = async (cards) => {
    if (!api()?.quiz?.match) return;
    setMatchLoading(true);
    try {
      const ids = (cards || []).map((card) => card.id).filter(Boolean);
      if (!ids.length) return;
      const raw = await api().quiz.match({ scope: { cards: ids, sources: ["all"] }, count: ids.length });
      const data = raw?.data ?? raw;
      const items = Array.isArray(data?.items) ? data.items : [];
      if (!items.length) {
        reportError((data && data.message) || "阅读词汇暂无可用的中英匹配题（可能缺少释义）");
        setQuizSession(null);
        setQueue([]);
        setQuizKind("setup");
        setReviewStage(null);
        setPendingReadingCards([]);
        setMode("review");
        loadQueue();
        refreshMeta();
        return;
      }
      setMatchItems(items);
      setQuizKind("match");
      setQuizSession(null);
      setReviewStage("reading");
      setMode("quiz");
    } catch (err) {
      reportError(err?.message || "生成匹配题失败", () => beginReadingMatch(cards));
    } finally {
      setMatchLoading(false);
    }
  };

  const startStudyReview = async (writingWanted, readingWanted) => {
    // W9-f 防竞态：重复点击「开始复习」时第二次直接忽略，避免并发拉起两轮复习
    if (reviewBusyRef.current) return;
    reviewBusyRef.current = true;
    setQueueLoading(true);
    reportError(null);
    try {
      const w = Math.max(0, Number(writingWanted) || 0);
      const r = Math.max(0, Number(readingWanted) || 0);
      if (!w && !r) { reportError("请先设置写作词汇或阅读词汇数量"); return; }
      const response = await api().getQueue({ newLimit: prefsRef.current.dailyNewGoal, writingLimit: w, readingLimit: r });
      const counts = response?.counts;
      if (counts && Number.isFinite(counts.writingAvailable)) {
        setVocabCounts({ writing: Number(counts.writingAvailable) || 0, reading: Number(counts.readingAvailable) || 0 });
      }
      setNextDue(response?.nextDue || null);
      const writingCards = (response?.writingCards || []).slice(0, w);
      const readingCards = (response?.readingCards || []).slice(0, r);
      if (!writingCards.length && !readingCards.length) {
        reportError("当前没有可复习的词，去「观看单词」学习新词吧");
        return;
      }
      setPendingReadingCards(readingCards);
      if (writingCards.length) {
        const cards = writingCards.map((card) => ({ ...card, queueKind: card.queueKind || "due" }));
        setQueue(cards);
        setQuizSession({ sessionId: null, items: cards });
        setQuizKind("review");
        setMatchItems(null);
        setReviewStage("writing");
        setQuizIndex(0);
        setQuery("");
        setMode("quiz");
      } else {
        await beginReadingMatch(readingCards);
      }
    } catch (err) {
      reportError({ message: err?.message || "读取复习队列失败", code: err?.code }, () => startStudyReview(writingWanted, readingWanted));
    } finally {
      reviewBusyRef.current = false;
      setQueueLoading(false);
    }
  };

  // 生词「中英匹配」：选项全部为形近易混词，避免一眼选出
  const startMatch = async (count) => {
    if (!api()?.quiz?.match) return;
    setMatchLoading(true);
    try {
      const raw = await api().quiz.match({ scope: { categories: ["new"], sources: ["all"] }, count: Number(count) || 15 });
      const data = raw?.data ?? raw;
      const items = Array.isArray(data?.items) ? data.items : [];
      if (!items.length) {
        reportError((data && data.message) || "没有可测的生词");
        return;
      }
      setMatchItems(items);
      setQuizKind("match");
      setQuizSession(null);
      setMode("quiz");
    } catch (err) {
      reportError(err?.message || "生成匹配题失败", () => startMatch(count));
    } finally {
      setMatchLoading(false);
    }
  };

  const startWrongPractice = (items) => {
    const cards = (items || []).map((card) => ({ ...card, queueKind: "wrong" }));
    setQueue(cards);
    setQuizSession({ sessionId: null, items: cards });
    setQuizKind("wrong");
    setMatchItems(null);
    setQuizIndex(0);
    setQuery("");
    setMode("quiz");
  };

  const startPaperReview = () => {
    refreshMeta();
    loadQueue();
    loadBrowse("");
    setMode("view");
  };

  // W9-b 一键导入示例词库：成功后刷新数据、关掉引导并跳到「观看单词」
  const importSamples = useCallback(async () => {
    if (!api()?.importSamples || sampleBusy) return;
    setSampleBusy(true);
    try {
      const res = await api().importSamples();
      const inserted = Number(res?.inserted) || 0;
      const duplicate = Number(res?.duplicate) || 0;
      if (inserted > 0) {
        toastBus.success(`已导入示例词库 ${inserted} 张卡片${duplicate ? `（${duplicate} 张已存在）` : ""}`, { actionLabel: "去观看", onAction: () => setMode("view") });
        dismissOnboard();
        await refreshMeta();
        loadQueue();
        loadBrowse(deckId);
        setMode("view");
      } else {
        toastBus.info("示例词库已存在，无需重复导入");
        dismissOnboard();
      }
    } catch (err) {
      reportError({ message: err?.message || "导入示例词库失败", code: err?.code }, () => importSamples());
    } finally {
      setSampleBusy(false);
    }
  }, [sampleBusy, dismissOnboard, refreshMeta, loadQueue, loadBrowse, deckId, reportError]);

  // 设置里「每日新词目标」变化后重取队列（首次挂载跳过，避免与首屏加载重复）
  const goalInited = useRef(false);
  useEffect(() => {
    if (!goalInited.current) { goalInited.current = true; return; }
    loadQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.dailyNewGoal]);

  // 全局快捷键：Ctrl/Cmd+K 命令面板 · Ctrl/Cmd+Z 撤销 · ? 帮助 · Esc 关闭浮层
  useEffect(() => {
    const handler = (event) => {
      const el = document.activeElement;
      const tag = el?.tagName;
      const editable = tag === "INPUT" || tag === "TEXTAREA" || Boolean(el?.isContentEditable);
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key;
      if (key === "Escape") {
        if (paletteOpen) { event.preventDefault(); setPaletteOpen(false); return; }
        if (helpOpen) { event.preventDefault(); setHelpOpen(false); return; }
      }
      if (mod && !event.shiftKey && !event.altKey && typeof key === "string" && key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (mod && !event.shiftKey && typeof key === "string" && key.toLowerCase() === "z") {
        // 输入框内且有内容时，保留浏览器/输入法原生撤销，不劫持
        if (editable && (el.value || el.isContentEditable)) return;
        if (!undoBus.size) return;
        event.preventDefault();
        undoBus.undo().then((entry) => { if (entry) toastBus.success(`已撤销：${entry.label || "上一步"}`); });
        return;
      }
      if (!editable && !mod && !event.altKey && (key === "?" || (event.shiftKey && key === "/"))) {
        event.preventDefault();
        setHelpOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [paletteOpen, helpOpen]);

  // 命令面板可执行的动作集合（每次渲染重建，闭包引用最新的 mode/cards）
  const paletteCommands = [
    { id: "mode-review", label: "去：学习复习", keywords: "review 复习 学习 到期 新词", run: () => switchMode("review") },
    { id: "mode-view", label: "去：观看单词", keywords: "view 观看 单词 浏览 跟打", run: () => switchMode("view") },
    { id: "mode-quiz", label: "去：小测", keywords: "quiz 小测 测试", run: () => switchMode("quiz") },
    { id: "mode-sentence", label: "去：长难句", keywords: "sentence 长难句 拆解", run: () => switchMode("sentence") },
    { id: "mode-writing", label: "去：写作", keywords: "writing 写作 模板 句式", run: () => switchMode("writing") },
    { id: "mode-stats", label: "去：学习看板", keywords: "stats 统计 看板 正确率 走势 打卡", run: () => switchMode("stats") },
    { id: "mode-library", label: "去：词库", keywords: "library 词库 卡片 收藏", run: () => switchMode("library") },
    { id: "mode-paper", label: "去：阅读", keywords: "paper 真题 试卷 pdf 外刊", run: () => switchMode("paper") },
    { id: "mode-wrong", label: "去：错词本", keywords: "wrong 错词", run: () => switchMode("wrong") },
    { id: "mode-import", label: "去：导入词表", keywords: "import 导入 word csv", run: () => { switchMode("library"); setLibraryImportOpen(true); } },
    { id: "start-review", label: "开始复习（写作+阅读）", keywords: "start review 复习 开始 写作 阅读", run: () => startStudyReview(prefsRef.current.writingReviewCount, prefsRef.current.readingReviewCount) },
    {
      id: "toggle-mastered",
      label: "对当前词标熟 / 取消",
      keywords: "mastered 熟词 标熟 当前",
      run: () => { const card = cards[viewIndex]; if (card) toggleMastered(card); },
    },
    { id: "open-settings", label: "打开设置", keywords: "settings 设置 偏好 keymap 按键", run: () => setSettingsOpen(true) },
    { id: "open-help", label: "查看快捷键帮助", keywords: "help 快捷键 帮助", run: () => setHelpOpen(true) },
  ];

  const inspector = useMemo(() => {
    if (mode === "view") {
      const deck = decks.find((item) => item.id === deckId);
      return {
        title: deck ? deck.name : "全部词库",
        count: browseTotal || cards.length,
        items: cards,
        index: viewIndex,
        onJump: setViewIndex,
        hasMore: cards.length < (browseTotal || 0),
        onLoadMore: () => loadBrowse(deckId, { offset: browseOffset + cards.length, append: true }),
      };
    }
    return {
      title: "本组队列",
      count: queue.length,
      items: queue,
      index: quizIndex,
      onJump: setQuizIndex,
    };
  }, [mode, decks, deckId, cards, browseTotal, browseOffset, viewIndex, queue, quizIndex, loadBrowse]);

  if (!api()) {
    return (
      <div className="tw-page tw-page-error">
        <div className="tw-error">没有检测到英语学习插件接口，请确认应用已完整重启。</div>
      </div>
    );
  }

  return (
    <div className={`tw-page ${isManage ? "is-manage" : ""} ${mode === "quiz" ? "is-quiz" : ""} ${hideInspector ? "is-no-inspector" : ""} ${prefs.focusMode ? "is-focus" : ""} ${prefs.reducedMotion ? "is-reduced-motion" : ""}`} style={{ "--tw-read": String(prefs.readScale) }}>
      <aside className="tw-rail">
        <div className="tw-brand">
          <span className="tw-brand-mark">E</span>
          <span>英语学习</span>
        </div>

        <nav className="tw-nav">
          {NAV_ITEMS.filter((item) => item.group === "study").map((item) => (
            <button
              key={item.id}
              type="button"
              className={`tw-nav-item ${mode === item.id ? "active" : ""}`}
              aria-current={mode === item.id ? "page" : undefined}
              onClick={() => switchMode(item.id)}
            >
              <span className="tw-nav-icon"><Icon name={item.icon} size={15} /></span>
              <span>{item.label}</span>
              {item.id === "review" && (stats?.dueCount || 0) > 0 ? <span className="tw-nav-badge is-warn">{stats.dueCount}</span> : null}
            </button>
          ))}
          <div className="tw-nav-sep" />
          {NAV_ITEMS.filter((item) => item.group === "manage").map((item) => (
            <button
              key={item.id}
              type="button"
              className={`tw-nav-item ${mode === item.id ? "active" : ""}`}
              aria-current={mode === item.id ? "page" : undefined}
              onClick={() => switchMode(item.id)}
            >
              <span className="tw-nav-icon"><Icon name={item.icon} size={15} /></span>
              <span>{item.label}</span>
              {item.id === "wrong" && wrongCount > 0 ? <span className="tw-nav-badge is-warn">{wrongCount}</span> : null}
            </button>
          ))}
        </nav>

        <div className="tw-rail-foot">
          <button
            type="button"
            className="tw-btn tw-btn-ghost tw-rail-refresh"
            onClick={() => { refreshMeta(); loadQueue(); loadBrowse(deckId); }}
          >
            刷新数据
          </button>
          <button type="button" className="tw-btn tw-btn-ghost tw-rail-refresh" onClick={() => setSettingsOpen(true)}>
            设置
          </button>
        </div>
      </aside>

      {settingsOpen ? (
        <div className="tr-drawer-mask" onClick={() => setSettingsOpen(false)}>
          <aside className="tr-drawer" onClick={(event) => event.stopPropagation()}>
            <div className="tr-drawer-head">
              <h3>设置</h3>
              <button type="button" className="tw-btn tw-btn-ghost" onClick={() => setSettingsOpen(false)}>关闭</button>
            </div>
            <div className="tr-drawer-body">
              <h4>观看页键位</h4>
              {(["next", "prev", "clear"]).map((key) => (
                <div key={key} style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                  <span style={{ flex: 1 }}>{KEY_LABELS[key]}</span>
                  <code style={{ minWidth: 90 }}>{bindingLabel(keymap[key])}</code>
                  <button type="button" className="tw-btn tw-btn-ghost" onClick={() => setRecording(key)}>{recording === key ? "按下新键…" : "修改"}</button>
                </div>
              ))}
              <p className="tw-hint">点「修改」后按下想要的按键组合（如 Shift+Enter）。设置仅对本机生效。</p>
              <button
                type="button"
                className="tw-btn tw-btn-ghost"
                onClick={() => { setKeymap(DEFAULT_KEYMAP); saveKeymap(DEFAULT_KEYMAP); }}
              >
                恢复默认（Enter 下一张 · Shift+Enter 上一张）
              </button>

              <hr style={{ margin: "18px 0 12px", border: 0, borderTop: "1px solid var(--line)" }} />
              <h4>阅读偏好</h4>
              <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                <span style={{ flex: 1 }}>专注阅读<span className="tw-hint" style={{ display: "block" }}>隐藏右侧词表，阅读区更宽，减少干扰</span></span>
                <button
                  type="button"
                  className={`tw-btn ${prefs.focusMode ? "" : "tw-btn-ghost"}`}
                  aria-pressed={prefs.focusMode}
                  onClick={() => updatePref({ focusMode: !prefs.focusMode })}
                >
                  {prefs.focusMode ? "已开启" : "开启"}
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                <span style={{ flex: 1 }}>减少动效<span className="tw-hint" style={{ display: "block" }}>关闭过渡与动画，长时间阅读更稳</span></span>
                <button
                  type="button"
                  className={`tw-btn ${prefs.reducedMotion ? "" : "tw-btn-ghost"}`}
                  aria-pressed={prefs.reducedMotion}
                  onClick={() => updatePref({ reducedMotion: !prefs.reducedMotion })}
                >
                  {prefs.reducedMotion ? "已开启" : "开启"}
                </button>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                <span style={{ flex: 1 }}>阅读字号<span className="tw-hint" style={{ display: "block" }}>调节释义与说明文字大小</span></span>
                <select
                  className="tw-input"
                  style={{ width: 110 }}
                  value={prefs.readScale}
                  onChange={(event) => updatePref({ readScale: Number(event.target.value) })}
                >
                  <option value={0.9}>小</option>
                  <option value={1}>标准</option>
                  <option value={1.15}>大</option>
                </select>
              </label>

              <hr style={{ margin: "18px 0 12px", border: 0, borderTop: "1px solid var(--line)" }} />
              <h4>学习节奏</h4>
              <label style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                <span style={{ flex: 1 }}>复习批大小<span className="tw-hint" style={{ display: "block" }}>每轮学习复习默认取多少词，复习页里仍可临时调整</span></span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  className="tw-input"
                  style={{ width: 90 }}
                  value={prefs.reviewBatch}
                  onChange={(event) => updatePref({ reviewBatch: Math.max(1, Math.min(200, Number(event.target.value) || 1)) })}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                <span style={{ flex: 1 }}>写作词汇复习数量<span className="tw-hint" style={{ display: "block" }}>一次复习先默写多少个「词组+写作词汇」</span></span>
                <QtyInput
                  className="tw-input"
                  style={{ width: 90 }}
                  min={0}
                  max={200}
                  value={prefs.writingReviewCount}
                  onChange={(n) => updatePref({ writingReviewCount: n })}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                <span style={{ flex: 1 }}>阅读词汇复习数量<span className="tw-hint" style={{ display: "block" }}>一次复习做多少个「生词」中英匹配</span></span>
                <QtyInput
                  className="tw-input"
                  style={{ width: 90 }}
                  min={0}
                  max={200}
                  value={prefs.readingReviewCount}
                  onChange={(n) => updatePref({ readingReviewCount: n })}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                <span style={{ flex: 1 }}>每日新词目标<span className="tw-hint" style={{ display: "block" }}>学习队列每天最多推送多少新词</span></span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  className="tw-input"
                  style={{ width: 90 }}
                  value={prefs.dailyNewGoal}
                  onChange={(event) => updatePref({ dailyNewGoal: Math.max(0, Math.min(200, Number(event.target.value) || 0)) })}
                />
              </label>
              <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "10px 0" }}>
                <span style={{ flex: 1 }}>拼写检查<span className="tw-hint" style={{ display: "block" }}>默认关闭，避免红色下划线干扰；开启后作答框显示拼写提示</span></span>
                <button
                  type="button"
                  className={`tw-btn ${prefs.enableSpellcheck ? "" : "tw-btn-ghost"}`}
                  aria-pressed={prefs.enableSpellcheck}
                  onClick={() => updatePref({ enableSpellcheck: !prefs.enableSpellcheck })}
                >
                  {prefs.enableSpellcheck ? "已开启" : "已关闭"}
                </button>
              </div>
              <p className="tw-hint">设置仅对本机生效，保存后立即应用。</p>
            </div>
          </aside>
        </div>
      ) : null}

      {mode !== "writing" ? (
        <main className="tw-stage">
        {isManage ? (
          <header className="tw-manage-head">
            <div>
              <h2>{MODE_TITLES[mode]}</h2>
              <p>{MODE_HINTS[mode]}</p>
            </div>
          </header>
        ) : null}

        {error ? <ErrorBanner error={error} onDismiss={() => reportError(null)} /> : null}

        {mode === "view" ? (
          <div className="tw-mobile-search">
            <Icon name="search" size={15} />
            <input
              value={query}
              onChange={(event) => onBrowseQuery(event.target.value)}
              placeholder="搜索单词或释义"
              aria-label="搜索单词或释义"
            />
          </div>
        ) : null}

        <div className={`tw-stage-body ${isManage ? "is-manage" : ""}`}>
          {mode === "review" ? (
            <div className="tw-studyhub">
              {showOnboarding ? (
                <OnboardingCard
                  onImport={() => { switchMode("library"); setLibraryImportOpen(true); }}
                  onSample={importSamples}
                  onSettings={() => setSettingsOpen(true)}
                  onDismiss={dismissOnboard}
                  importing={sampleBusy}
                />
              ) : null}
              <div className="tw-studyhub-head">
                <div className="tw-studyhub-left">
                  <div className="tw-seg">
                    <button type="button" className={studySeg === "learn" ? "on" : ""} onClick={() => setStudySeg("learn")}>学习</button>
                    <button type="button" className={studySeg === "review" ? "on" : ""} onClick={() => setStudySeg("review")}>复习</button>
                  </div>
                  <div className="tw-studyhub-prog">
                    <div className="tw-prog-item">
                      <div className="tw-prog-top"><span>学习进度</span><span>已跟打 {learnTouched} / 共 {learnTotalPool} 词</span></div>
                      <div className="tw-prog"><i style={{ width: `${learnProgress}%` }} /></div>
                    </div>
                    <div className="tw-prog-item">
                      <div className="tw-prog-top"><span>复习进度</span><span>已复习 {reviewedToday} / {reviewPlanned} 词 · {reviewProgress}%</span></div>
                      <div className="tw-prog is-green"><i style={{ width: `${reviewProgress}%` }} /></div>
                    </div>
                  </div>
                </div>
                <button type="button" className="tw-btn tw-btn-ghost tw-settings-entry" onClick={() => setSettingsOpen(true)} title="设置">⚙ 设置</button>
              </div>
              {studySeg === "learn" ? (
                <LearnPane
                  decks={decks}
                  deckId={learnDeckId}
                  onDeckChange={handleLearnDeckChange}
                  batchSize={learnBatchSize}
                  onBatchSizeChange={setLearnBatchSize}
                  poolCount={learnPool.length}
                  typingFresh={learnPool.filter((item) => !(Number(item.typingCount) || 0)).length}
                  previewWords={learnPool}
                  onStart={beginLearnRound}
                  onMasterWord={markPoolMastered}
                  loading={learnLoading}
                />
              ) : (
              <StudyReviewPane
                stats={stats}
                queue={queue}
                loading={queueLoading}
                wrongCount={wrongCount}
                nextDue={nextDue}
                onStartReview={startStudyReview}
                defaultWriting={prefs.writingReviewCount}
                defaultReading={prefs.readingReviewCount}
                onMasterWord={markQueueMastered}
                writingAvailable={vocabCounts.writing}
                readingAvailable={vocabCounts.reading}
              />
              )}
            </div>
          ) : null}

          {mode === "learnShadow" ? (
            <div className="tw-learn-wrap">
              <div className="tw-learn-bar">
                <div className="tw-learn-bar-info">
                  <b>学习 · 第 {learnPass} 遍</b>
                  <span className="tw-muted">本遍已跟打 {learnDone.size} / {learnCards.length} 词</span>
                </div>
                <span style={{ flex: 1 }} />
                <button type="button" className="tw-btn tw-btn-primary" onClick={goLearnQuiz}>去小测</button>
                <button type="button" className="tw-btn tw-btn-ghost" onClick={replayLearnPass}>再来一遍（继续巩固这 {learnCards.length} 个）</button>
                <button type="button" className="tw-btn tw-btn-ghost" onClick={() => { setStudySeg("learn"); setMode("review"); }}>返回</button>
              </div>
              <BrowsePane
                cards={learnCards}
                index={viewIndex}
                setIndex={setViewIndex}
                loading={false}
                onReload={() => { /* 学习批不刷新队列 */ }}
                onToggleStar={toggleStar}
                onJumpProvenance={jumpToProvenance}
                keymap={keymap}
                onToggleMastered={toggleMastered}
                readScale={prefs.readScale}
                onAdjustRead={(delta) => updatePref({ readScale: Math.max(0.85, Math.min(1.4, Math.round((prefs.readScale + delta) * 100) / 100)) })}
                onCardGreen={handleLearnCardGreen}
              />
            </div>
          ) : null}

          {mode === "view" ? (
            <BrowsePane cards={cards} index={viewIndex} setIndex={setViewIndex} loading={cardsLoading} onReload={() => loadBrowse(deckId)} onToggleStar={toggleStar} onJumpProvenance={jumpToProvenance} keymap={keymap} onToggleMastered={toggleMastered} readScale={prefs.readScale} onAdjustRead={(delta) => updatePref({ readScale: Math.max(0.85, Math.min(1.4, Math.round((prefs.readScale + delta) * 100) / 100)) })} offset={browseOffset} total={browseTotal} onRandom={randomBrowse} onPrev={() => goToGlobalIndex(browseOffset + viewIndex - 1)} onNext={() => goToGlobalIndex(browseOffset + viewIndex + 1)} onFirst={() => goToGlobalIndex(0)} onLast={() => goToGlobalIndex((browseTotal || cards.length) - 1)} deckName={deckId ? (decks.find((d) => d.id === deckId)?.name || "全部词库") : "全部词库"} />
          ) : null}

          {mode === "quiz" ? (
            quizKind === "match" ? (
              <MatchPane
                items={matchItems || []}
                loading={matchLoading}
                onAnswered={refreshMeta}
                onExit={() => { setMatchItems(null); setQuizKind("setup"); setReviewStage(null); setPendingReadingCards([]); setMode("review"); loadQueue(); refreshMeta(); }}
              />
            ) : quizSession ? (
              <QuizPane
                queue={queue}
                index={quizIndex}
                setIndex={setQuizIndex}
                loading={false}
                spellCheckEnabled={prefs.enableSpellcheck}
                onReload={
                  quizKind === "review"
                    ? () => { setQuizSession(null); setQueue([]); setQuizKind("setup"); setReviewStage(null); setPendingReadingCards([]); setMode("review"); loadQueue(); refreshMeta(); }
                    : quizKind === "wrong"
                      ? () => { setQuizSession(null); setQueue([]); setQuizKind("setup"); setMode("wrong"); refreshMeta(); }
                      : quizKind === "learn"
                        ? () => { setQuizSession(null); setQueue([]); setQuizIndex(0); setQuizKind("setup"); setStudySeg("learn"); setMode("review"); }
                        : () => { setQuizSession(null); setQueue([]); setQuizKind("setup"); loadQuizAvailable(); }
                }
                onAnswered={refreshMeta}
                onContinue={
                  quizKind === "review" && pendingReadingCards.length
                    ? () => beginReadingMatch(pendingReadingCards)
                    : undefined
                }
                continueLabel={quizKind === "review" && pendingReadingCards.length ? `继续：阅读词汇中英匹配（${pendingReadingCards.length} 词）` : "继续"}
                doneTitle={quizKind === "review" && pendingReadingCards.length ? "写作词汇默写完成" : "本轮小测完成"}
                doneSub={quizKind === "review" && pendingReadingCards.length ? "接下来进入阅读词汇中英匹配。" : "其余未一次答对的卡片已保留在错题本，并累计错误次数。"}
                onRestartBatch={quizKind === "learn" || (quizKind === "review" && pendingReadingCards.length) ? undefined : () => switchMode("review")}
                onOpenWrong={() => switchMode("wrong")}
                reloadLabel={quizKind === "learn" ? "返回学习设置" : (quizKind === "review" && pendingReadingCards.length ? "返回复习" : "刷新队列")}
              />
            ) : (
              <QuizSetup
                available={quizAvailable}
                coverage={quizCoverage}
                decks={decks}
                busy={quizStarting}
                error={quizSetupError}
                onStart={startQuiz}
                onStartMatch={startMatch}
                matchBusy={matchLoading}
              />
            )
          ) : null}
          {mode === "library" ? (
            <LibraryPane
              decks={decks}
              tags={tags}
              onChanged={refreshMeta}
              starredCount={stats?.starredCount || 0}
              onToggleStar={toggleStar}
              importOpen={libraryImportOpen}
              onImportOpenChange={setLibraryImportOpen}
            />
          ) : null}
          {mode === "wrong" ? <WrongPane decks={decks} onPractice={startWrongPractice} onJumpProvenance={jumpToProvenance} /> : null}
          {mode === "paper" ? <PaperPane onReview={startPaperReview} onLibraryChanged={refreshMeta} jump={paperJump} /> : null}
          {mode === "sentence" ? <SentenceTab /> : null}
          {mode === "stats" ? <OverviewPane dailyNewGoal={prefs.dailyNewGoal} /> : null}
        </div>
        </main>
      ) : null}

      {/* 写作直接使用外层 Stage + Inspector 两栏，挖空面板才能落到最右侧空白区。 */}
      {mode === "writing" ? (
        <React.Suspense fallback={<div className="tw-pane tw-pane-empty"><span>正在载入写作面板…</span></div>}>
          <WritingPane onOpenLibrary={() => switchMode("library")} />
        </React.Suspense>
      ) : null}

      {!hideInspector ? (
        <Inspector
          title={inspector.title}
          count={inspector.count}
          items={inspector.items}
          index={inspector.index}
          onJump={inspector.onJump}
          query={query}
          onQuery={onBrowseQuery}
          hasMore={inspector.hasMore}
          onLoadMore={inspector.onLoadMore}
          loadMoreBusy={browseMoreBusy}
          deckKey={deckId || "all"}
          extra={mode === "view" ? (
            <select
              className="tw-deck-select"
              value={deckId}
              onChange={(event) => {
                const next = event.target.value;
                writeLastDeckId(next);
                setDeckId(next);
                loadBrowse(next);
              }}
              aria-label="选择词库"
            >
              <option value="">全部词库</option>
              {decks.map((deck) => <option key={deck.id} value={deck.id}>{deck.name}</option>)}
            </select>
          ) : null}
        />
      ) : null}

      <BottomBar
        index={mode === "view" ? (browseOffset + viewIndex) : mode === "quiz" ? quizIndex : 0}
        total={mode === "view" ? (browseTotal || cards.length) : mode === "quiz" ? queue.length : 0}
        mode={mode}
        stats={stats}
        planned={planned}
        progress={progress}
      />

      {/* W1 共享底座（二）：Toast / 命令面板 / 快捷键帮助 */}
      <OfflineNotice online={online} />
      <ToastHost />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={paletteCommands} />
      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}
