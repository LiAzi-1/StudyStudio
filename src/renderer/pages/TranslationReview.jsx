import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import PaperReader from "./paper/PaperReader.jsx";
import ExampleProvenance from "./paper/ExampleProvenance.jsx";
import ExampleList from "./paper/ExampleList.jsx";
import RecommendList from "./paper/RecommendList.jsx";
import QuizSetup from "./QuizSetup.jsx";
import WritingPane from "./english/WritingPane.jsx";
import Icon from "../components/ui/Icon.jsx";
import { playKey, playError, playLevelUp, primeAudio } from "../lib/typingFx.js";
import { speakText, stopSpeaking } from "../lib/speech.js";

import { correctPrefixLength, groupMaskTokens, revealHint, underscoreSlots } from "../../shared/quizMask.mjs";
import "../translation-review.css";

const NAV_ITEMS = [
  { id: "review", label: "学习复习", icon: "book-open", group: "study" },
  { id: "view", label: "观看单词", icon: "book-open", group: "study" },

  { id: "quiz", label: "小测", icon: "check", group: "study" },
  { id: "sentence", label: "长难句", icon: "quote", group: "study" },
  { id: "writing", label: "写作", icon: "file-text", group: "study" },
  { id: "library", label: "词库", icon: "grid", group: "manage" },
  { id: "paper", label: "真题卷", icon: "file-text", group: "manage" },
  { id: "wrong", label: "错词本", icon: "circle-x", group: "manage" },
  { id: "import", label: "导入", icon: "upload", group: "manage" },
];

const MODE_TITLES = {
  review: "学习复习",
  view: "观看单词",
  quiz: "小测",
  sentence: "长难句",
  writing: "写作",
  library: "词库",
  paper: "真题卷",
  wrong: "错词本",
  import: "导入",
};

const MODE_HINTS = {
  review: "一站式学习与复习：查看今日到期/新词队列，一键复习到期卡、错词，或去观看单词学新词",
  view: "浏览词条并直接跟打：Enter 下一张、Shift+Enter 上一张（可在「设置」改键），逐字符反馈拼写",
  quiz: "看中文与例句挖空，写出英文表达；判分结果写入 FSRS 与错词本",
  sentence: "成分拆解 + 英译中练习；练习只自查，不写复习调度",
  writing: "看模板、学结构、练句式、懂思路；选中词/词组先标记分类，再决定是否加入词库",
  library: "查看并整理已导入的卡片",
  paper: "导入 PDF / Word 真题卷，选中生词或句子后打标、入库、做长难句分析",
  wrong: "判分未通过的卡片会自动进入，答对后自动移出",
  import: "支持 Word 表格、CSV、TSV、TXT 导入",
};

const STATE_LABELS = ["新卡", "学习中", "复习中", "重学"];
const RATING_LABELS = { 1: "重来", 2: "困难", 3: "良好", 4: "简单" };

const CATEGORY_META = {
  new: { label: "生词", mark: "N" },

  writing: { label: "写作词汇", mark: "W" },
  phrase: { label: "词组", mark: "P" },
};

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

/** 单词荧光：原文里被标记过→红色荧光，否则淡灰色荧光。 */
function rareHiStyle(focus, marked) {
  const key = String(focus || "").trim().toLowerCase();
  if (!key) return undefined;
  const hot = marked instanceof Set && marked.has(key);
  if (!hot) return undefined;
  return { background: "linear-gradient(transparent 60%, rgba(239,68,68,.35) 60%)", borderRadius: 3 };
}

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
  const needle = String(focus || "").trim();
  if (!source || !needle) return source;
  const lower = source.toLowerCase();
  const key = needle.toLowerCase();
  const parts = [];
  let cursor = 0;
  let index = lower.indexOf(key, cursor);
  let seq = 0;
  while (index >= 0) {
    if (index > cursor) parts.push(<span key={`t${seq += 1}`}>{source.slice(cursor, index)}</span>);
    parts.push(<mark key={`m${seq += 1}`}>{source.slice(index, index + needle.length)}</mark>);
    cursor = index + needle.length;
    index = lower.indexOf(key, cursor);
  }
  if (cursor < source.length) parts.push(<span key={`t${seq += 1}`}>{source.slice(cursor)}</span>);
  return parts.length ? parts : source;
}

/** 用匹配锚点高亮例句（支持词形/间隔命中）；无锚点时回退精确匹配 */
function highlightAnchors(text, anchors) {
  const source = String(text || "");
  const list = (Array.isArray(anchors) ? anchors : [])
    .filter((anchor) => Number.isFinite(anchor?.start) && Number.isFinite(anchor?.end) && anchor.end > anchor.start)
    .sort((left, right) => left.start - right.start);
  if (!source || !list.length) return null;
  const parts = [];
  let cursor = 0;
  let seq = 0;
  for (const anchor of list) {
    const start = Math.max(0, Math.min(anchor.start, source.length));
    const end = Math.max(start, Math.min(anchor.end, source.length));
    if (start < cursor) continue;
    if (start > cursor) parts.push(<span key={`t${seq += 1}`}>{source.slice(cursor, start)}</span>);
    parts.push(<mark key={`m${seq += 1}`}>{source.slice(start, end)}</mark>);
    cursor = end;
  }
  if (cursor < source.length) parts.push(<span key={`t${seq += 1}`}>{source.slice(cursor)}</span>);
  return parts.length ? parts : null;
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
      <div className="tw-dots" aria-hidden="true">
        {Array.from({ length: Math.min(total || 0, 12) }).map((_v, i) => {
          const mapped = total > 12 ? Math.round((i / 11) * (total - 1)) : i;
          return <i key={i} className={mapped < index ? "is-done" : mapped === index ? "is-active" : ""} />;
        })}
      </div>
      <span className="tw-status-mode">{MODE_TITLES[mode] || mode}</span>
      <span className="tw-spacer" />
      <span>今日 {done} / {planned}</span>
      <div className="tw-progress"><i style={{ width: `${progress}%` }} /></div>
      <span>到期 {stats?.dueCount ?? 0}</span>
      <span>新卡 {stats?.newCount ?? 0}</span>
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

function CardEditor({ card, onClose, onSaved }) {  const [meaning, setMeaning] = useState(stripVariantNote(card.hint_zh || card.prompt_zh || ""));
  const [example, setExample] = useState(card.answer_en || "");
  const [exampleZh, setExampleZh] = useState(stripVariantNote(card.prompt_zh || ""));
  const [source, setSource] = useState(card.source_ref || "");
  const [category, setCategory] = useState(card.primary_category || "new");
  const [note, setNote] = useState(card.pitfall || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [examples, setExamples] = useState([]);
  const [exBusy, setExBusy] = useState(false);
  const [exError, setExError] = useState("");
  const [suggestingId, setSuggestingId] = useState("");
  const [suggestion, setSuggestion] = useState(null);
  const [genBusy, setGenBusy] = useState(false);
  const [genError, setGenError] = useState("");
  const [catBusy, setCatBusy] = useState(false);
  const [catHint, setCatHint] = useState("");

  const aiGenExample = async () => {
    if (genBusy) return;
    setGenBusy(true);
    setGenError("");
    try {
      const raw = await api().paper.exampleGenerate({ focusEn: card.focus_en, hintZh: meaning });
      const data = raw?.data ?? raw;
      if (data?.ok === false) { setGenError(data.message || "AI 生成失败"); return; }
      if (data?.exampleEn) setExample(data.exampleEn);
      if (data?.exampleZh) setExampleZh(data.exampleZh);
    } catch (err) {
      setGenError(err?.message || "AI 生成失败");
    } finally {
      setGenBusy(false);
    }
  };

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
      });
      if (!response || response.ok === false) throw new Error(response?.message || "保存失败");
      onSaved?.();
      onClose?.();
    } catch (err) {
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
  const useSuggestion = (ex, text) => {
    setExamples((prev) => prev.map((item) => {
      if (item.id !== ex.id) return item;
      const current = String(item.__alt ?? (Array.isArray(item.altAnswers) ? item.altAnswers.join(", ") : ""));
      return { ...item, __alt: [current, text].filter(Boolean).join(", ") };
    }));
    setSuggestion(null);
  };

  return (
    <form className="tw-card-editor" onSubmit={save}>
      <header className="tw-ed-head">
        <div className="tw-ed-head-main">
          <div className="tw-ed-title">{card.focus_en || card.headword || "未命名词条"}</div>
          <div className="tw-ed-sub">
            {card.pron ? <span className="tw-ed-pron">{card.pron}</span> : <span className="tw-ed-pron is-empty">无音标</span>}
            <span className="tw-ed-dot" />
            <span>{CATEGORY_META[category]?.label || "生词"}</span>
          </div>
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
          <button type="button" className="tw-btn tw-btn-ghost" style={{ marginLeft: "auto", fontSize: 12, padding: "2px 8px" }} disabled={genBusy} onClick={aiGenExample}>{genBusy ? "生成中…" : "AI 生成例句"}</button>
        </div>
        {genError ? <div style={{ color: "#b45309", fontSize: 12, marginBottom: 4 }}>{genError}</div> : null}
        <textarea className="tw-input tw-ed-textarea" rows={3} value={example} onChange={(event) => setExample(event.target.value)} placeholder="英文例句（没有现成例句可点右上角 AI 生成）" />
        <input
          className="tw-input tw-ed-gap"
          value={exampleZh}
          onChange={(event) => setExampleZh(event.target.value)}
          placeholder="例句中文翻译（小测题面显示在这句英文下面）"
        />
        <div className="tw-ed-meta-row">
          <span>{example.trim() ? `${example.trim().split(/\s+/).length} 词` : "未填写"}</span>

        </div>
      </section>

      <div className="tw-ed-grid">
        <label className="tw-ed-field">来源
          <input className="tw-input" value={source} onChange={(event) => setSource(event.target.value)} placeholder="真题卷 / 词表" />
        </label>
        <label className="tw-ed-field">分类
          <div style={{ display: "flex", gap: 6 }}>
            <select className="tw-input" value={category} onChange={(event) => setCategory(event.target.value)} style={{ flex: 1 }}>
              <option value="new">生词</option>
              <option value="writing">写作词汇</option>
              <option value="phrase">词组</option>
            </select>
            <button type="button" className="tw-btn tw-btn-ghost" disabled={catBusy} onClick={aiClassify}>{catBusy ? "…" : "AI 分类"}</button>
          </div>
          {catHint ? <span className="tw-ed-tip">{catHint}</span> : null}
        </label>
      </div>

      <label className="tw-ed-field">避坑提醒
        <input className="tw-input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="可选，例如：注意与 polish up 区分" />
      </label>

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
              placeholder="同义答案（逗号分隔）"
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
                {suggestion.candidates.length
                  ? suggestion.candidates.map((cand, i) => (
                    <button key={`${cand.text}-${i}`} type="button" className="tw-btn tw-btn-ghost tw-btn-sm" title={cand.reason || ""} onClick={() => useSuggestion(ex, cand.text)}>+ {cand.text}</button>
                  ))
                  : <span className="tw-hint">AI 未给出候选</span>}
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
      {error ? <div className="tw-error">{error}</div> : null}
      <div className="tw-card-editor-actions">
        <button type="submit" className="tw-btn tw-btn-primary" disabled={busy}>{busy ? "保存中…" : "保存卡片"}</button>
        <button type="button" className="tw-btn tw-btn-ghost" onClick={onClose} disabled={busy}>取消</button>
      </div>
    </form>
  );
}

function BrowsePane({ cards, index, setIndex, loading, onReload, onToggleStar, onJumpProvenance, keymap = DEFAULT_KEYMAP }) {
  const [rareMarked, setRareMarked] = useState(() => new Set());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await api()?.paper?.markedWords?.();
        const data = raw?.data ?? raw;
        const list = Array.isArray(data?.words) ? data.words : [];
        if (!cancelled) setRareMarked(new Set(list.map((word) => String(word).trim().toLowerCase()).filter(Boolean)));
      } catch { /* 标记词不可用时忽略荧光 */ }
    })();
    return () => { cancelled = true; };
  }, []);
  const [showRelation, setShowRelation] = useState(false);
  const [editing, setEditing] = useState(false);
  const [typedWords, setTypedWords] = useState([]);
  const [wordIndex, setWordIndex] = useState(0);
  const typedWordsRef = useRef([]);
  const wordIndexRef = useRef(0);
  const [imeActive, setImeActive] = useState(false);
  const [hideZh, setHideZh] = useState(() => {
    try { return window.localStorage.getItem("openexam:view:hideZh") === "1"; } catch { return false; }
  });
  const toggleHideZh = () => setHideZh((value) => {
    const next = !value;
    try { window.localStorage.setItem("openexam:view:hideZh", next ? "1" : "0"); } catch { /* 忽略 */ }
    return next;
  });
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

  useEffect(() => {
    setWordInfo(null);
    const word = String(targetOf(card) || "").trim();
    if (!card || !/^[A-Za-z][A-Za-z'’\-,.;:?!() ]*$/.test(word)) return undefined;
    let cancelled = false;
    api()?.paper?.wordInfo?.({ word }).then((response) => {
      const data = response?.ok === false ? null : (response?.data ?? response);
      if (!cancelled && data && data.ok !== false) setWordInfo(data);
    }).catch(() => { /* 词典不可用时保留 phrase 占位 */ });
    return () => { cancelled = true; };
  }, [card?.id]);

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
        // 删除已输入字符（后退已改为 Shift+Enter 或设置里的键位）
        event.preventDefault();
        const index = wordIndexRef.current;
        const next = [...typedWordsRef.current];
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
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [showRelation, cards.length, setIndex]);

  if (!card) {
    return (
      <div className="tw-pane tw-pane-empty">
        <PaneEmpty
          icon="book-open"
          title={loading || cards.length > 0 ? "正在载入词库…" : "这个词库还没有卡片"}
          description="先去「导入」导入一份词表；导入后会自动出现在这里。"
          actions={(
            <button type="button" className="tw-btn" onClick={onReload} disabled={loading}>
              {loading ? "刷新中…" : "刷新词库"}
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
  let cardDetails = detailsCacheRef.current.key === card.id ? detailsCacheRef.current.node : null;
  if (!cardDetails) {
    cardDetails = (() => {
    const acceptedKeys = new Set((card.accepted_answers || []).map((text) => String(text).trim().toLowerCase()));
    // 优先使用导入时带中文注释的推荐表达；旧数据回退到 alternatives_en，并借卡片释义补中文
    const recommendedSource = Array.isArray(card.recommendations) && card.recommendations.length
      ? card.recommendations
      : String(card.alternatives_en || "")
        .split("/")
        .map((text) => text.trim())
        .filter(Boolean)
        .filter((text) => !acceptedKeys.has(text.toLowerCase()))
        .map((text) => ({ en: text, zh: "" }));
    const recommendations = recommendedSource
      .map((item) => ({ en: item.en, zh: item.zh || card.hint_zh || "" }))
      .filter((item) => item.en);
    const tgt = targetOf(card);
    const ttl = headlineOf(card);
    return (
      <>
        <section className="tw-section">
          <div className="tw-section-title">
            例句
            {card.example_match ? (
              <span className={`tw-chip ${card.example_match.ratio === 1 ? "is-new" : "is-warn"}`}>
                {card.example_match.ratio === 1 ? "短语已标注" : `命中 ${Math.round(card.example_match.ratio * 100)}%`}
              </span>
            ) : null}
          </div>
          {card.answer_en ? (
            <div className="tw-sentence">
              <p className="tw-sentence-en">
                {highlightAnchors(card.answer_en, card.example_match?.anchors)
                  || highlightFocus(card.answer_en, tgt || ttl)}
                <button type="button" className="tw-sound tw-sentence-sound" onClick={() => speakText(card.answer_en)} aria-label="朗读例句" title="朗读例句"><Icon name="volume" size={14} /></button>
              </p>
              {stripVariantNote(card.prompt_zh) ? <p className="tw-sentence-zh">{stripVariantNote(card.prompt_zh)}</p> : null}
            </div>
          ) : (
            <div className="tw-muted">暂无例句</div>
          )}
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

        {card.trigger_zh || card.pattern_en ? (
          <section className="tw-section tw-row">
            <div className="tw-row-label">句型与触发</div>
            <div className="tw-row-body">
              {card.trigger_zh ? <span className="tw-chip">{card.trigger_zh}</span> : null}
              {card.pattern_en ? <span className="tw-pattern">{card.pattern_en}</span> : null}
            </div>
          </section>
        ) : null}

        <RecommendList card={card} fallback={recommendations} onChanged={onReload} />

        {(card.accepted_answers || []).length ? (
          <section className="tw-section tw-row">
            <div className="tw-row-label">近义表达</div>
            <div className="tw-row-body">
              {card.accepted_answers.map((answer, i) => <span key={i} className="tw-chip">{answer}</span>)}
            </div>
          </section>
        ) : null}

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
            <NoteEditor cardId={card.id} />
            <OverrideBar cardId={card.id} />
            <button type="button" className="tw-btn" onClick={() => setShowRelation(true)}>打开记忆树</button>
          </div>
        </details>
      </>
    );
    })();
    detailsCacheRef.current = { key: card.id, node: cardDetails };
  }

  return (
    <div className="tw-pane tw-pane-view">
      <style>{`@keyframes fxEmerge{from{opacity:0;transform:translateY(4px) scale(.86)}to{opacity:1;transform:none}} .tw-typed-track.is-fx .tw-typed-char{animation:fxEmerge .26s ease both} .tw-typed-char{transition:color .12s ease} @keyframes fxGreenPop{0%{transform:scale(1)}45%{transform:scale(1.06)}100%{transform:scale(1)}} .tw-word.is-green-pop{animation:fxGreenPop .45s ease} .tw-typed-word.is-ph{margin:0 .12em} .tw-typed-word.is-ph .tw-typed-char.is-ph{color:#9ca3af;font-style:italic;opacity:.85} .tw-sentence-en.is-blind{color:transparent;text-shadow:0 0 7px rgba(205,205,210,.6);-webkit-text-fill-color:transparent;user-select:none} .tw-sentence-en.is-blind input,.tw-sentence-en.is-blind textarea{-webkit-text-fill-color:initial;color:#e5e7eb;text-shadow:none} .tw-sentence-en.is-blind .tw-quiz-fallback-label,.tw-sentence-en.is-blind .tw-quiz-fallback-zh{-webkit-text-fill-color:initial;color:#9ca3af;text-shadow:none}`}</style>
      <TopNav
        prevLabel={cards[index - 1] ? headlineOf(cards[index - 1]) : ""}
        nextLabel={cards[index + 1] ? headlineOf(cards[index + 1]) : ""}
        onPrev={() => { autoTokenRef.current += 1; stopSpeaking(); setIndex(Math.max(0, index - 1)); }}
        onNext={() => { autoTokenRef.current += 1; stopSpeaking(); setIndex(Math.min(cards.length - 1, index + 1)); }}
        prevDisabled={index <= 0}
        nextDisabled={index >= cards.length - 1}
        center={card.tag || "未分类"}
      />

      <div className="tw-scroll" ref={scrollRef}>
        <div className="tw-word-head">
          <button
            type="button"
            className={`tw-star ${card.starred ? "is-on" : ""}`}
            onClick={() => onToggleStar?.(card)}
            aria-pressed={Boolean(card.starred)}
            title={card.starred ? "取消收藏（移出积累本）" : "加入积累本"}
          >
            {card.starred ? <Icon name="star-filled" size={17} /> : <Icon name="star" size={17} />}
          </button>

          <div className="tw-word-phon">
            {(() => {
              // 短语卡会拿到逐词音标（"develop /…/ · the /…/ · …"），整串塞一行会断成几截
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
          <h1 className={`tw-word tw-word-typing${greenPop ? " is-green-pop" : ""}`} style={{ fontSize: wordSize, ...rareHiStyle(card.focus_en, rareMarked) }}>
            <TypingText tokens={buildDisplayTokens(card)} typedWords={typedWords} wordIndex={wordIndex} fxOn={fxOn} />
          </h1>
          <div className="tw-type-hint">
            直接打字跟背 · <kbd>{bindingLabel(keymap.next)}</kbd> 下一张 · <kbd>{bindingLabel(keymap.prev)}</kbd> 上一张 · <kbd>{bindingLabel(keymap.clear)}</kbd> 清空 · 请用英文输入法
          </div>
          {imeActive ? (
            <div className="tw-type-hint" style={{ color: "#b45309", fontWeight: 600 }}>
              检测到中文输入法，请按 Shift 切到英文后再打（系统仅装微软拼音，无法自动切换）
            </div>
          ) : null}
          {pattern && pattern !== term ? <div className="tw-word-pattern">句型：{pattern}</div> : null}
          <div className="tw-word-def">{hideZh ? <span style={{ color: "#9ca3af" }}>中文已隐藏</span> : (stripVariantNote(card.hint_zh || card.prompt_zh) || "—")}</div>
          <div className="tw-word-chips">
            <CategoryBadge category={card.primary_category} />
            {card.tag ? <span className="tw-chip">{card.tag}</span> : null}
            <span className="tw-chip">{stateLabel(card.state)}</span>
            {card.queueKind ? <span className="tw-chip is-new">{card.queueKind === "new" ? "新卡" : "到期复习"}</span> : null}
          </div>
          <DictionaryLinks word={target || term} />
          <div className="tw-view-toolbar">
            <button
              type="button"
              className="tw-tool-btn"
              onClick={toggleHideZh}
              aria-pressed={hideZh}
              title={hideZh ? "显示本页中文释义" : "隐藏本页中文释义"}
            >
              <Icon name={hideZh ? "eye" : "eye-off"} size={14} />
              <span>{hideZh ? "显示中文" : "隐藏中文"}</span>
            </button>
            <button type="button" className="tw-tool-btn" onClick={toggleSound} aria-pressed={soundOn} title="打字音效开关">
              <Icon name={soundOn ? "bell" : "bell-off"} size={14} />
              <span>{soundOn ? "音效开" : "音效关"}</span>
            </button>
            <button type="button" className="tw-tool-btn" onClick={toggleFx} aria-pressed={fxOn} title="打字动效开关">
              <Icon name={fxOn ? "sparkles" : "sparkles-off"} size={14} />
              <span>{fxOn ? "动效开" : "动效关"}</span>
            </button>
            {editing ? null : (
              <button type="button" className="tw-tool-btn" onClick={() => setEditing(true)} title="编辑这张卡片">
                <Icon name="pencil" size={14} />
                <span>编辑卡片</span>
              </button>
            )}
          </div>
          {editing ? (
            <CardEditor card={card} onClose={() => setEditing(false)} onSaved={onReload} />
          ) : null}
        </div>

        {cardDetails}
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

function QuizPane({ queue, index, setIndex, loading, onReload, onAnswered }) {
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

  const target = card ? targetOf(card) : "";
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
      const existing = prev[cardId] || { mastered: false, bestScore: 0, attempts: 0, wrongAttempts: 0 };
      // mastered 只表示「本轮第一次就无提示拼对」，一旦错过，后续答对也不改回 true。
      const mastered = existing.mastered || Boolean(patch.mastered);
      return {
        ...prev,
        [cardId]: {
          mastered,
          bestScore: mastered ? 1 : 0,
          attempts: existing.attempts + 1,
          wrongAttempts: existing.wrongAttempts + (Number(patch.wrongAttempts) || 0),
        },
      };
    });
  };

  useEffect(() => {
    setAnswer("");
    setInputCaret(0);
    setMultiAnswers(multiBlanks ? multiBlanks.map(() => "") : []);
    setResult(null);
    setMessage("");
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
        recordOutcome(card.id, { mastered: firstTryCorrect });
        setResult(response);
        return;
      }
      // 答错：不显示答案，按阶梯给提示
      const nextError = errorCount + 1;
      setErrorCount(nextError);
      playError();
      recordOutcome(card.id, { wrongAttempts: 1 });
      if (nextError === 1) {
        // 第 1 次：清空为纯下划线（显示字数），但记住用户刚提交的尝试，供下一次按前缀给提示
        setHint(1);
        if (blank.blanked && expectedAnswer) {
          const slots = underscoreSlots(expectedAnswer);
          setAnswer(slots);
          setInputCaret(0);
        }
        setMessage("答错 1 次：已显示字数，再试一次。");
      } else {
        // 第 2 次起：按用户最近一次提交的尝试，标出已拼对的前缀，并多给出一个字母（单调递增）
        const attempt = lastAnswerRef.current || answer.replace(/_/g, "");
        const prefix = correctPrefixLength(attempt, expectedAnswer);
        const nextRevealed = Math.max(revealed, prefix + 1);
        setRevealed(nextRevealed);
        setHint(2);
        if (blank.blanked && expectedAnswer) {
          const nextAnswer = revealHint(attempt, expectedAnswer, nextRevealed);
          setAnswer(nextAnswer);
          const empty = nextAnswer.indexOf("_");
          setInputCaret(empty === -1 ? nextAnswer.length : empty);
        }
        setMessage(`答错 ${nextError} 次：已标出你拼对的部分，并给出下一个字母，继续补全。`);
      }
    } catch (error) {
      setMessage(error?.message || "提交失败");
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
      setErrorCount(3);
      setHint(2);
      if (!usingMulti && expected) {
        setRevealed(Array.from(String(expected)).filter((c) => c !== " ").length);
      }
      setResult(response || { grade: { verdict: "wrong", score: 0 }, rating: 1 });
      recordOutcome(card.id, { wrongAttempts: 1 });
      onAnswered?.(response);
      // 显示答案时朗读单词
      speakWord();
    } catch (error) {
      setMessage(error?.message || "提交失败");
    } finally {
      setBusy(false);
    }
  };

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
    const limit = blank.blanked ? blank.answer.length : 160;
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
    return (
      <div className="tw-pane tw-pane-empty">
        <strong>{loading ? "正在载入队列…" : finished ? "本轮小测完成" : "今日队列已清空"}</strong>
        {finished ? (() => {
          const total = queue.length;
          const firstTry = queue.filter((c) => cardOutcomes[c.id]?.mastered).length;
          const rate = total ? Math.round((firstTry / total) * 100) : 0;
          return (
            <span>
              {`已走完 ${total} 张卡片：首次答对 ${firstTry}/${total}（${rate}%）；其余均保留在错题本，并累计错误次数。`}
            </span>
          );
        })() : <span>新卡会按导入顺序加入；到期卡会在设定时间后自动出现。</span>}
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

      <div className="tw-scroll" ref={scrollRef}>
        <div className="tw-quiz-head">
          <div className="tw-quiz-head-top">
            <div className="tw-quiz-chips">
              {card.queueKind === "new" ? <span className="tw-chip is-new">新卡</span> : <span className="tw-chip">到期复习</span>}
              {card.tag ? <span className="tw-chip">{card.tag}</span> : null}
              {card.primary_category ? <CategoryBadge category={card.primary_category} /> : null}
            </div>
            {!result && !multiBlanks && Boolean(target) ? (
              <button
                type="button"
                className="tw-quiz-hint-btn"
                onClick={advanceHint}
                disabled={busy || (blank.blanked && expectedAnswer && !answer.includes("_"))}
                title={hint === 0 ? "提示 · 显示字数" : "提示 · 再给一个字母"}
              >
                {hint === 0 ? "显示字数" : "再给一个字母"}
              </button>
            ) : null}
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
                          const nextValue = event.target.value
                            .replace(/[\u4e00-\u9fa5]/g, "")
                            .replace(/\s+/g, " ")
                            .slice(0, blank.answer.length);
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
                        maxLength={blank.answer.length}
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
                      {isSentenceCard ? "例句未覆盖考点，按中文提示默写整句" : "按中文提示写出英文"}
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
                      placeholder="在此输入英文"
                      inputMode="latin"
                      lang="en"
                      spellCheck={false}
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

          {hint > 0 && !result ? (
            <div className="tw-hint-panel">
              <span>{hintSteps[hint - 1] || "—"}</span>
              <button type="button" className="tw-hint-close" onClick={() => {
                setHint(0);
                setAnswer("");
                setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
              }}>撤销提示</button>
            </div>
          ) : null}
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
          {message ? <div className="tw-error">{message}</div> : null}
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

                    {word.actual && word.actual !== word.expected ? <em>（你填 {word.actual}）</em> : null}
                  </span>
                ))}
                <span className="tw-word-accuracy">
                  准确率 {Math.round((Number(result.grade.score) || 0) * 1000) / 10}%
                </span>
              </div>
            ) : null}
            {card.answer_en ? <div className="tw-result-example">{highlightFocus(card.answer_en, (multiBlanks ? multiExpected : blank.answer) || target)}</div> : null}
            {result.grade?.verdict === "correct" ? null : <DiffLine grade={result.grade} />}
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

function NoteEditor({ cardId }) {
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let alive = true;
    api()?.note?.get?.({ cardId }).then((response) => {
      if (!alive) return;
      if (response?.ok) { setNote(response.note || ""); setSaved(response.note || ""); }
    }).catch(() => { /* 忽略 */ });
    return () => { alive = false; };
  }, [cardId]);

  const save = async () => {
    setBusy(true);
    setMessage("");
    try {
      const response = await api().note.set({ cardId, note });
      if (response?.ok) { setSaved(note); setMessage("已保存"); }
      else setMessage("保存失败");
    } catch (err) { setMessage(err?.message || "保存失败"); }
    finally { setBusy(false); }
  };

  return (
    <div className="tw-note">
      <div className="tw-section-title">我的笔记（不影响默写与判分）</div>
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

function SentenceBreakdown({ cardId, text = "", zhText = "", autoRun = false }) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [on, setOn] = useState(null);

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

function RelationDrawer({ cardId, onClose }) {
  const [tree, setTree] = useState(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [enriching, setEnriching] = useState(false);
  const [promoting, setPromoting] = useState("");
  const [open, setOpen] = useState({ kin: true, variant: true, phrase: true, confusable: true });
  const [leaf, setLeaf] = useState("");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setMessage("");
    api()?.tree?.get?.({ cardId }).then((response) => {
      if (!alive) return;
      if (response?.ok) setTree(response.tree);
      else setMessage(response?.message || response?.code || "无法生成记忆树");
    }).catch((err) => { if (alive) setMessage(err?.message || "无法生成记忆树"); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [cardId]);

  useEffect(() => { setLeaf(""); }, [cardId]);

  const toggleBranch = (type) => setOpen((prev) => ({ ...prev, [type]: !prev[type] }));

  // AI 补充：同根词 / 易混词，写进同一词库并标为拓展词
  const enrich = async () => {
    if (!api()?.tree?.enrich) return;
    setEnriching(true);
    setMessage("");
    try {
      const response = await api().tree.enrich({ cardId });
      if (response?.tree) setTree(response.tree);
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

  return (
    <div className="tr-drawer-mask" onClick={onClose}>
      <aside className="tr-drawer" onClick={(event) => event.stopPropagation()}>
        <div className="tr-drawer-head">
          <strong>记忆树</strong>
          <span className="tr-spacer" />
          <button
            type="button"
            className="tr-btn"
            onClick={enrich}
            disabled={enriching || !cardId}
            title="用 AI 补同根词与易混词，补出来的词会写进同一词库并标记为拓展词"
          >
            {enriching ? "补充中…" : "AI 补充"}
          </button>
          <button type="button" className="tr-btn" onClick={onClose}>关闭</button>
        </div>
        <div className="tr-drawer-body">
          {message ? <div className="tr-tip">{message}</div> : null}
          {loading ? <div className="tr-tip">正在整理记忆树…</div> : null}
          {!loading && tree && totalItems === 0 ? (
            <div className="tr-tip">
              这个词在词库里还没有可归并的同根词与易混词。点右上角「AI 补充」，
              补出来的词会写进同一词库并标为拓展词，默认不进复习队列。
            </div>
          ) : null}
          {tree ? (
            <>
              <div className="mt-root">
                <div className="mt-root-label">根 · 考点词组</div>
                <div className="mt-root-word">{tree.root.text}</div>
                {tree.root.hintZh ? <div className="mt-root-hint">{tree.root.hintZh}</div> : null}
                {tree.root.tag ? <span className="mt-root-tag">{tree.root.tag}</span> : null}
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

              <ul className="mt-tree">
                {tree.branches.map((branch) => (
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
                        {branch.items.length ? branch.items.map((item, index) => {
                          const key = `${branch.type}-${index}`;
                          return (
                            <button
                              key={key}
                              type="button"
                              className={`mt-leaf ${leaf === key ? "is-on" : ""}`}
                              onClick={() => setLeaf(leaf === key ? "" : key)}
                            >
                              <MemoryDot state={item.state} />
                              <span className="mt-leaf-word">{item.text}</span>
                              {item.gloss ? <span className="mt-leaf-gloss">{item.gloss}</span> : null}
                              {item.isExtension ? <span className="mt-leaf-ext">拓展</span> : null}
                            </button>
                          );
                        }) : <div className="mt-empty">暂无</div>}
                        {openLeaf && openLeaf.key.startsWith(`${branch.type}-`) ? (
                          <div className="mt-leaf-detail">
                            <div className="mt-detail-word">{openLeaf.item.text}</div>
                            {openLeaf.item.gloss ? <div className="mt-detail-hint">{openLeaf.item.gloss}</div> : null}
                            {openLeaf.item.exampleEn ? <p className="mt-detail-example">{openLeaf.item.exampleEn}</p> : null}
                            <div className="mt-detail-meta">
                              <span>{STATE_LABELS[Math.min(3, Math.max(0, Number(openLeaf.item.state) || 0))]}</span>
                              {openLeaf.item.kind === "variant" ? <span>可替换表达</span> : null}
                              {openLeaf.item.isExtension ? (
                                <span className="mt-detail-ext">
                                  {openLeaf.item.kind === "confusable" ? "AI 补充 · 易混" : "AI 补充 · 同根"}
                                </span>
                              ) : null}
                            </div>
                            {openLeaf.item.isExtension ? (
                              <button
                                type="button"
                                className="tr-btn mt-detail-promote"
                                disabled={promoting === openLeaf.item.cardId}
                                onClick={() => promote(openLeaf.item)}
                              >
                                {promoting === openLeaf.item.cardId ? "加入中…" : "加入学习队列"}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>

              <div className="mt-foot">同根词按词族归并、易混词按形近不同族判定；带「拓展」标记的是 AI 补充、尚未进学习队列的词。</div>
            </>
          ) : null}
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

function LibraryPane({ decks, tags, onChanged, starredCount = 0, onToggleStar }) {
  const [rareMarked, setRareMarked] = useState(() => new Set());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await api()?.paper?.markedWords?.();
        const data = raw?.data ?? raw;
        const list = Array.isArray(data?.words) ? data.words : [];
        if (!cancelled) setRareMarked(new Set(list.map((word) => String(word).trim().toLowerCase()).filter(Boolean)));
      } catch { /* 标记词不可用时忽略荧光 */ }
    })();
    return () => { cancelled = true; };
  }, []);
  const [selectedDeck, setSelectedDeck] = useState("");
  const [filters, setFilters] = useState({ tag: "", category: "" });
  const [keyword, setKeyword] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [extensions, setExtensions] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [relationCard, setRelationCard] = useState("");
  const [cards, setCards] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [categoryStats, setCategoryStats] = useState(null);

  const PAGE_SIZE = 120;

  const isStarred = selectedDeck === "__starred";
  const currentDeck = decks.find((deck) => deck.id === selectedDeck) || null;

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

  const purgeLegacy = async () => {
    if (!api()) return;
    if (!window.confirm?.("将删除标记为「旧整句卡」的卡片及其复习记录，词组卡不受影响。继续吗？")) return;
    await api().purgeLegacy({ confirm: true });
    await load();
    onChanged?.();
  };

  const removeOne = async (card) => {
    if (!api()?.deleteCard || !card?.id) return;
    if (!window.confirm?.(`从词库删除「${headlineOf(card)}」？该单词的卡片与例句会一并移除。`)) return;
    await api().deleteCard({ cardId: card.id });
    await load();
    onChanged?.();
  };

  const changeCategory = async (cardId, primary) => {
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
  };

  const toggleStar = async (card) => {
    if (!api() || !card?.id) return;
    if (onToggleStar) await onToggleStar(card);
    else await api().setStar({ cardId: card.id, starred: !card.starred });
    setCards((prev) => prev.map((item) => (item.id === card.id ? { ...item, starred: !card.starred } : item)));
    onChanged?.();
  };

  if (!currentDeck && !isStarred) {
    return (
      <div className="tr-library tw-manage-pane">
        {drawer ? <TemplateDrawer decks={decks} onClose={() => setDrawer(false)} /> : null}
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
        {!isStarred ? <button type="button" className="tw-btn" onClick={() => setDrawer(true)}>卡片模板</button> : null}
        {!isStarred ? <button type="button" className="tw-btn" onClick={purgeLegacy}>清理旧整句卡</button> : null}
      </div>

      <div className="tr-filters">
        <select value={filters.tag} onChange={(event) => setFilters((prev) => ({ ...prev, tag: event.target.value }))}>
          <option value="">全部标签</option>
          {tags.map((tag) => <option key={tag.tag} value={tag.tag}>{tag.tag}（{tag.count}）</option>)}
        </select>
        <select value={filters.category} onChange={(event) => setFilters((prev) => ({ ...prev, category: event.target.value }))}>
          <option value="">全部分类</option>
          <option value="new">生词{categoryStats ? `（${categoryStats.new}）` : ""}</option>

          <option value="writing">写作词汇{categoryStats ? `（${categoryStats.writing}）` : ""}</option>
          <option value="phrase">词组{categoryStats ? `（${categoryStats.phrase}）` : ""}</option>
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
          placeholder="搜索中文或英文"
        />
        <button type="button" className="tw-btn" onClick={() => { load(0, false); onChanged?.(); }}>{loading ? "加载中…" : "刷新"}</button>
        <span className="tr-filter-count">
          {loading ? "读取中" : `共 ${total} 张${cards.length < total ? ` · 已显示 ${cards.length}` : ""}`}
        </span>
      </div>

      <div className={`tr-card-list${loading && cards.length ? " is-busy" : ""}`}>
        {cards.map((card) => (
          <article key={card.id} className="tr-card-item" onClick={() => setRelationCard(card.id)} onContextMenu={(event) => { event.preventDefault(); removeOne(card); }}>
            <div className="tr-card-main">
              <div className="tr-card-focus" style={rareHiStyle(card.focus_en, rareMarked)}>
                {card.focus_en ? displayFocus(card.display_en || card.focus_en) : <span className="tr-legacy-tag">旧整句卡（未转换）</span>}
                {card.is_extension ? (
                  <span className="tr-ext-tag" title="AI 补充的拓展词：默认不进复习队列，可在记忆树里「加入学习」">
                    拓展
                  </span>
                ) : null}
                <CardAiFix card={card} onFixed={patchCard} />
              </div>
              <div className="tr-card-hint">{condenseHint(card.hint_zh || card.prompt_zh || card.trigger_zh) || "—"}</div>
            </div>
            <div className="tr-card-side" onClick={(event) => event.stopPropagation()}>
              <button
                type="button"
                className={`tw-star-sm ${card.starred ? "is-on" : ""}`}
                onClick={() => toggleStar(card)}
                title={card.starred ? "取消收藏（移出积累本）" : "加入积累本"}
                aria-pressed={Boolean(card.starred)}
              >
                {card.starred ? <Icon name="star-filled" size={14} /> : <Icon name="star" size={14} />}
              </button>
              <CategoryBadge category={card.primary_category} />
              <select
                className="tr-cat-select"
                value={card.primary_category || "new"}
                onChange={(event) => changeCategory(card.id, event.target.value)}
                aria-label="修改卡片分类"
              >
                <option value="new">生词</option>

                <option value="writing">写作词汇</option>
                <option value="phrase">词组</option>
              </select>
              <span className="tr-pill">{cardKindLabel(card)}</span>
              {card.tag ? <span className="tr-pill">{card.tag}</span> : null}
              <span className={`tr-state tr-state-${card.state}`}>{stateLabel(card.state)}</span>
            </div>
          </article>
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
    </div>
  );
}

function WrongPane({ decks = [], onPractice }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selectedDeck, setSelectedDeck] = useState("");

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
        <button type="button" className="tw-btn tw-btn-primary" disabled={!visibleItems.length} onClick={() => onPractice(visibleItems)}>
          开始错词小测（{visibleItems.length}）
        </button>
      </div>
      <div className="tr-wrong-list">
        {visibleItems.map((card) => (
          <div className="tr-wrong-item" key={card.id}>
            <div className="tr-wrong-main">
              <div className="tr-wrong-prompt">{headlineOf(card)}</div>
              <div className="tr-wrong-answer">{condenseHint(card.hint_zh || card.prompt_zh) || "—"}</div>
              {card.tag ? <span className="tr-pill">{card.tag}</span> : null}
            </div>
            <div className="tr-wrong-side">
              <div className="tr-wrong-count">错 {card.wrong_count} 次</div>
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

  const purgeLegacy = async () => {
    if (!api()) return;
    if (!window.confirm?.("将删除标记为「旧整句卡」的卡片及其复习记录，词组卡不受影响。继续吗？")) return;
    setAiBusy(true);
    try {
      const response = await api().purgeLegacy({ confirm: true });
      setAiMessage(response?.success ? `已清理旧整句卡 ${response.removed || 0} 条` : response?.message || "清理失败");
      onImported?.();
    } catch (err) {
      setAiMessage(err?.message || "清理失败");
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

      <div className="tr-import-card">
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
          <button type="button" className="tw-btn" onClick={purgeLegacy} disabled={aiBusy}>
            清理旧整句卡
          </button>
          <button type="button" className="tw-btn tw-btn-danger" onClick={rebuildAll} disabled={aiBusy}>
            重建词库（清空并重新导入）
          </button>
        </div>
        <div className="tw-muted">清理只删除“旧整句卡”；重建会先备份，再清空全部卡片与复习记录。</div>
        {aiMessage ? <div className="tw-muted">{aiMessage}</div> : null}
      </div>

      {error ? <div className="tw-error">{error}</div> : null}
    </div>
  );
}

/* ------------------------------ 真题卷 ------------------------------ */

const PAPER_CATEGORY_META = {
  new: { label: "生词", hint: "第一次见或还没记牢的词" },
  writing: { label: "写作词汇", hint: "可以迁移到作文的表达" },
  phrase: { label: "词组", hint: "两个及以上单词组成的搭配或短语" },
};
const PAPER_DEFAULT_COLORS = { new: "#ffe7a8", writing: "#cfe6ff", phrase: "#fde68a" };

function readPaperColors() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PAPER_COLOR_KEY) || "{}");
    return {
      new: raw.new || PAPER_DEFAULT_COLORS.new,

      writing: raw.writing || PAPER_DEFAULT_COLORS.writing,
    };
  } catch {
    return { ...PAPER_DEFAULT_COLORS };
  }
}

/** 在段落里取包含所选范围的完整句子（按英文/中文句末标点切） */
function paperSentenceAround(text, start, end) {
  const source = String(text || "");
  let from = Math.max(0, Math.min(Number(start) || 0, source.length));
  let to = Math.max(from, Math.min(Number(end) || from, source.length));
  while (from > 0 && !/[.!?。！？]/.test(source[from - 1])) from -= 1;
  while (to < source.length && !/[.!?。！？]/.test(source[to - 1])) to += 1;
  return source.slice(from, to).trim() || source;
}

function PaperParagraph({ paragraph, activeMarkId, onMarkClick }) {
  const text = paragraph.text || "";
  const marks = [...(paragraph.marks || [])].sort((a, b) => a.start_offset - b.start_offset);
  const nodes = [];
  let cursor = 0;
  marks.forEach((mark) => {
    const from = Math.max(cursor, Math.min(Number(mark.start_offset) || 0, text.length));
    const to = Math.max(from, Math.min(Number(mark.end_offset) || from, text.length));
    if (from > cursor) nodes.push(text.slice(cursor, from));
    nodes.push(
      <mark
        key={mark.id}
        className={`paper-mark is-${mark.category} ${activeMarkId === mark.id ? "is-active" : ""} ${mark.card_id ? "is-linked" : ""}`}
        title={`${PAPER_CATEGORY_META[mark.category]?.label || "标记"}${mark.note ? ` · ${mark.note}` : ""}`}
        onClick={(event) => {
          event.stopPropagation();
          onMarkClick(mark, paragraph);
        }}
      >
        {text.slice(from, to)}
      </mark>,
    );
    cursor = to;
  });
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return (
    <p
      className={`paper-para ${paragraph.is_heading ? "is-heading" : ""}`}
      id={`paper-para-${paragraph.id}`}
      data-pid={paragraph.id}
    >
      {nodes}
    </p>
  );
}

function PaperMarkDialog({ draft, busy, error, onClose, onSubmit }) {
  const [meaning, setMeaning] = useState(draft?.meaning || "");
  const [note, setNote] = useState(draft?.note || "");
  const [category, setCategory] = useState(draft?.category || ((draft && String(draft.text || "").trim().split(/\s+/).filter(Boolean).length > 1) ? "phrase" : "new"));
  const [addToDeck, setAddToDeck] = useState(draft?.mode === "new");
  const [localError, setLocalError] = useState("");
  if (!draft) return null;
  const isExisting = draft.mode === "existing";
  const linked = isExisting && draft.linked;
  const needsMeaning = !linked;

  const submit = () => {
    if (needsMeaning && !meaning.trim()) {
      setLocalError("加入词库需要填写中文释义");
      return;
    }
    setLocalError("");
    onSubmit({ category, meaning: meaning.trim(), note: note.trim(), addToDeck: linked ? false : addToDeck });
  };

  return (
    <div className="paper-modal-mask" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <div className="paper-modal">
        <div className="paper-modal-head">
          <strong>{isExisting ? "标记详情" : `标记「${draft.text}」`}</strong>
          <button type="button" className="paper-icon-btn" onClick={onClose} aria-label="关闭"><Icon name="close" size={16} /></button>
        </div>
        <div className="paper-modal-body">
          <div className="paper-modal-word">{draft.text}</div>
          {draft.sentence ? <p className="paper-modal-sentence">{draft.sentence}</p> : null}
          <div className="paper-cat-row">
            {Object.entries(PAPER_CATEGORY_META).map(([key, meta]) => (
              <button
                key={key}
                type="button"
                className={`paper-cat-btn is-${key} ${category === key ? "is-on" : ""}`}
                onClick={() => setCategory(key)}
                disabled={isExisting}
                title={meta.hint}
              >
                {meta.label}
              </button>
            ))}
          </div>
          {needsMeaning ? (
            <label className="paper-field">
              <span>中文释义（加入词库必填）</span>
              <input value={meaning} onChange={(event) => setMeaning(event.target.value)} placeholder="例如：v. 目睹；见证" autoFocus />
            </label>
          ) : (
            <p className="paper-hint">这条标记已经加入词库，可直接在观看 / 小测里复习。</p>
          )}
          <label className="paper-field">
            <span>备注（可选）</span>
            <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：此处取僻义“经历”" />
          </label>
          {!isExisting ? (
            <label className="paper-check">
              <input type="checkbox" checked={addToDeck} onChange={(event) => setAddToDeck(event.target.checked)} />
              <span>标记后同时加入词库（进入复习）</span>
            </label>
          ) : null}
          {localError || error ? <div className="paper-form-error">{localError || error}</div> : null}
        </div>
        <div className="paper-modal-foot">
          <button type="button" className="tw-btn" onClick={onClose}>取消</button>
          {linked ? (
            <button type="button" className="tw-btn tw-btn-primary" onClick={onClose}>关闭</button>
          ) : (
            <button type="button" className="tw-btn tw-btn-primary" onClick={submit} disabled={busy}>
              {busy ? "处理中…" : isExisting ? "加入词库" : addToDeck ? "标记并加入词库" : "只做标记"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function PaperPane({ onReview, onLibraryChanged, jump }) {
  const [papers, setPapers] = useState([]);
  const [current, setCurrent] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [colors, setColors] = useState(readPaperColors);
  const [selection, setSelection] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [dialogError, setDialogError] = useState("");
  const [activeMark, setActiveMark] = useState(null);
  const [sentence, setSentence] = useState(null);
  const [jumpParagraphId, setJumpParagraphId] = useState("");
  const [structured, setStructured] = useState(true);
  const readerRef = useRef(null);
  const sideRef = useRef(null);

  const loadPapers = useCallback(async () => {
    if (!api()?.paper) return;
    try {
      setPapers((await api().paper.list()) || []);
    } catch (err) {
      setError(err?.message || "读取真题卷失败");
    }
  }, []);

  useEffect(() => { loadPapers(); }, [loadPapers]);

  // 选中标记或打开长难句时，把侧栏滚回顶部，保证详情立刻可见
  useEffect(() => {
    if (activeMark || sentence) sideRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
  }, [activeMark, sentence]);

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
      setSelection(null);
      setDialog(null);
      setActiveMark(null);
      setSentence(null);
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
    if (!window.confirm?.(`删除《${paper.title}》及其全部标记？词库里的卡片不会删除。`)) return;
    try {
      await api().paper.remove({ paperId: paper.id });
      if (current?.paper?.id === paper.id) setCurrent(null);
      await loadPapers();
    } catch (err) {
      setError(err?.message || "删除失败");
    }
  };

  const refreshCurrent = async () => {
    if (!current?.paper?.id) return;
    try {
      const data = await api().paper.get({ paperId: current.paper.id });
      if (data?.ok) setCurrent(data);
    } catch { /* 忽略刷新失败，保留当前内容 */ }
    loadPapers();
    onLibraryChanged?.();
  };

  const captureSelection = () => {
    if (!current || !readerRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const startNode = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const endNode = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
    const startPara = startNode?.closest?.("[data-pid]");
    const endPara = endNode?.closest?.("[data-pid]");
    if (!startPara || startPara !== endPara || !readerRef.current.contains(startPara)) {
      setSelection(null);
      return;
    }
    const paragraph = current.paragraphs.find((item) => item.id === startPara.dataset.pid);
    const raw = range.toString();
    const needle = raw.trim();
    if (!paragraph || !needle) {
      setSelection(null);
      return;
    }
    const pre = range.cloneRange();
    pre.selectNodeContents(startPara);
    pre.setEnd(range.startContainer, range.startOffset);
    let start = pre.toString().length + (raw.length - raw.trimStart().length);
    let end = start + needle.length;
    if (paragraph.text.slice(start, end) !== needle) {
      const at = paragraph.text.indexOf(needle);
      if (at < 0) {
        setSelection(null);
        return;
      }
      start = at;
      end = at + needle.length;
    }
    const rect = range.getBoundingClientRect();
    setSelection({
      paragraphId: paragraph.id,
      paragraphText: paragraph.text,
      text: needle,
      start,
      end,
      top: rect.top,
      left: rect.left,
      width: rect.width,
    });
  };

  const openNewMark = (category) => {
    if (!selection) return;
    setDialog({
      mode: "new",
      category,
      text: selection.text,
      paragraphId: selection.paragraphId,
      start: selection.start,
      end: selection.end,
      sentence: paperSentenceAround(selection.paragraphText, selection.start, selection.end),
    });
    setDialogError("");
    setSelection(null);
  };

  const openSentence = () => {
    if (!selection) return;
    setSentence({ text: paperSentenceAround(selection.paragraphText, selection.start, selection.end) });
    setSelection(null);
    window.getSelection?.()?.removeAllRanges?.();
  };

  const openExistingMark = (mark, paragraph) => {
    setActiveMark({ ...mark, paragraph });
    setDialog({
      mode: "existing",
      markId: mark.id,
      text: mark.text,
      category: mark.category,
      note: mark.note || "",
      sentence: paperSentenceAround(paragraph.text, mark.start_offset, mark.end_offset),
      linked: Boolean(mark.card_id),
    });
    setDialogError("");
  };

  const submitDialog = async ({ category, meaning, note, addToDeck }) => {
    if (!dialog || !current?.paper?.id) return;
    setBusy(true);
    setDialogError("");
    try {
      if (dialog.mode === "new") {
        const marked = await api().paper.addMark({
          paperId: current.paper.id,
          paragraphId: dialog.paragraphId,
          text: dialog.text,
          start: dialog.start,
          end: dialog.end,
          category,
          note,
        });
        if (addToDeck) {
          const added = await api().paper.addToDeck({
            markId: marked.mark.id,
            deckName: "真题卷",
            hintZh: meaning,
            note,
            category,
            sentence: dialog.sentence,
          });
          setNotice(added.duplicate
            ? `「${dialog.text}」已在词库中，未重复添加。`
            : `已把「${dialog.text}」加入词库「${added.deck?.name || "真题卷"}」，可在观看 / 小测中复习。`);
        } else {
          setNotice(`已标记「${dialog.text}」为${PAPER_CATEGORY_META[category].label}。`);
        }
      } else {
        const added = await api().paper.addToDeck({
          markId: dialog.markId,
          deckName: "真题卷",
          hintZh: meaning,
          note,
          category,
          sentence: dialog.sentence,
        });
        setNotice(added.duplicate
          ? `「${dialog.text}」已在词库中，未重复添加。`
          : `已把「${dialog.text}」加入词库，可在观看 / 小测中复习。`);
      }
      setActiveMark(null);
      window.getSelection?.()?.removeAllRanges?.();
      await refreshCurrent();
      setDialog(null);
    } catch (err) {
      setDialogError(err?.message || "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const removeMark = async (mark) => {
    if (!window.confirm?.(`删除「${mark.text}」的标记？已加入词库的卡片不会删除。`)) return;
    try {
      await api().paper.removeMark({ markId: mark.id });
      setActiveMark(null);
      await refreshCurrent();
      setNotice("已删除标记。");
    } catch (err) {
      setError(err?.message || "删除标记失败");
    }
  };

  const changeColor = (key, value) => {
    const next = { ...colors, [key]: value };
    setColors(next);
    try { window.localStorage.setItem(PAPER_COLOR_KEY, JSON.stringify(next)); } catch { /* 本地存储不可用时忽略 */ }
  };

  if (!api()?.paper) {
    return <div className="tw-pane tw-pane-empty"><strong>当前窗口没有加载到真题卷接口</strong><span>请重启应用后再试。</span></div>;
  }

  const colorVars = { "--paper-new": colors.new, "--paper-writing": colors.writing };
  const allMarks = current
    ? current.paragraphs.flatMap((paragraph) => (paragraph.marks || []).map((mark) => ({ ...mark, paragraph })))
    : [];

  return (
    <div className={`paper-pane ${current ? "is-reading" : ""}`} style={colorVars}>
      {!current ? (
        <>
          <div className="paper-toolbar" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="tw-btn tw-btn-primary" onClick={importPaper} disabled={busy}>
              {busy ? "导入中…" : "导入 PDF / Word"}
            </button>
          </div>
          {notice ? <div className="paper-notice">{notice}</div> : null}
          {error ? <div className="tw-error">{error}</div> : null}
          <div className="paper-grid">
            {papers.map((paper) => (
              <article key={paper.id} className="paper-card" onClick={() => openPaper(paper.id)}>
                <div className="paper-card-top">
                  <span className={`paper-kind is-${paper.kind}`}>{String(paper.kind || "").toUpperCase()}</span>
                  <span className="paper-card-date">{paper.created_at ? new Date(paper.created_at).toLocaleDateString() : ""}</span>
                </div>
                <strong className="paper-card-title">{paper.title}</strong>
                <span className="paper-card-sub">{paper.paragraph_count} 段 · {paper.mark_count} 处标记 · {paper.card_count} 词已入库</span>
                <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }} onClick={(event) => event.stopPropagation()}>
                  <button type="button" className="tw-btn tw-btn-ghost" style={{ padding: "2px 8px", fontSize: 12 }} onClick={() => uploadAnswer(paper)}>上传解析卷</button>
                  <button type="button" className="tw-btn tw-btn-ghost" style={{ padding: "2px 8px", fontSize: 12 }} onClick={() => repairExamples(paper)}>修复词表例句</button>
                </div>
                <button
                  type="button"
                  className="paper-card-del"
                  onClick={(event) => { event.stopPropagation(); removePaper(paper); }}
                >
                  删除
                </button>
              </article>
            ))}
            {!papers.length ? (
              <div className="paper-empty">
                <PaneEmpty
                  icon="file-text"
                  title="还没有导入真题卷"
                  description="支持 PDF、Word(.docx) 与 TXT；扫描版 PDF 需要先做 OCR。"
                  actions={(
                    <button type="button" className="tw-btn tw-btn-primary" onClick={importPaper} disabled={busy}>
                      {busy ? "导入中…" : "导入 PDF / Word"}
                    </button>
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
            <button type="button" className="tw-btn tw-btn-ghost" onClick={() => { setCurrent(null); setSelection(null); setActiveMark(null); setSentence(null); loadPapers(); }}>
              <Icon name="chevron-left" size={14} /> 全部试卷
            </button>
            <div className="paper-reader-title">
              <strong>{current.paper.title}</strong>
              <span>{String(current.paper.kind || "").toUpperCase()} · {current.paragraphs.length} 段 · {current.markCount} 处标记</span>
            </div>
            <span className="tw-spacer" />

            <button type="button" className="tw-btn" onClick={importPaper} disabled={busy}>{busy ? "导入中…" : "导入新试卷"}</button>
          </div>
          {notice ? <div className="paper-notice">{notice}<button type="button" className="paper-link-btn" onClick={onReview}>去复习</button></div> : null}
          {error ? <div className="tw-error">{error}</div> : null}
          <div className="paper-reader-body">
            <PaperReader paperId={current.paper.id} targetParagraphId={jumpParagraphId} targetExampleText={jump?.exampleText || ""} />
            <aside className="paper-side" ref={sideRef}>
              {sentence ? (
                <div className="paper-side-sec paper-sentence-sec">
                  <div className="paper-side-title">
                    长难句分析
                    <button type="button" className="paper-icon-btn" onClick={() => setSentence(null)} aria-label="关闭"><Icon name="close" size={16} /></button>
                  </div>
                  <p className="paper-sentence-source">{sentence.text}</p>
                  <SentenceBreakdown text={sentence.text} autoRun />
                </div>
              ) : null}

              {activeMark ? (
                <div className="paper-side-sec paper-mark-detail">
                  <div className="paper-side-title">标记详情</div>
                  <div className={`paper-detail-word is-${activeMark.category}`}>{activeMark.text}</div>
                  <p className="paper-detail-sentence">
                    {paperSentenceAround(activeMark.paragraph.text, activeMark.start_offset, activeMark.end_offset)}
                  </p>
                  <div className="paper-detail-meta">
                    {PAPER_CATEGORY_META[activeMark.category]?.label}
                    {activeMark.note ? ` · ${activeMark.note}` : ""}
                  </div>
                  <div className="paper-detail-actions">
                    {activeMark.card_id
                      ? <span className="paper-hint">已加入词库</span>
                      : <button type="button" className="tw-btn tw-btn-primary" onClick={() => openExistingMark(activeMark, activeMark.paragraph)}>加入词库</button>}
                    <button
                      type="button"
                      className="tw-btn"
                      onClick={() => setSentence({ text: paperSentenceAround(activeMark.paragraph.text, activeMark.start_offset, activeMark.end_offset) })}
                    >
                      长难句
                    </button>
                    <button type="button" className="tw-btn" onClick={() => removeMark(activeMark)}>删除标记</button>
                  </div>
                </div>
              ) : null}

              <div className="paper-side-sec">
                <div className="paper-side-title">标记 <span>{current.markCount}</span></div>
                <div className="paper-mark-list">
                  {allMarks.map((mark) => (
                    <button
                      key={mark.id}
                      type="button"
                      className={`paper-mark-row is-${mark.category} ${activeMark?.id === mark.id ? "active" : ""}`}
                      onClick={() => {
                        setActiveMark(mark);
                        document.getElementById(`paper-para-${mark.paragraph.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
                      }}
                    >
                      <i />
                      <span className="paper-mark-text">{mark.text}</span>
                      {mark.card_id
                        ? <span className="paper-mark-linked">已入库</span>
                        : <span className="paper-mark-cat">{PAPER_CATEGORY_META[mark.category]?.label}</span>}
                    </button>
                  ))}
                  {!current.markCount ? <div className="paper-side-empty">在左侧选中单词或短语即可打标。</div> : null}
                </div>
              </div>

              <div className="paper-side-sec">
                <div className="paper-side-title">标记配色</div>
                <div className="paper-colors">
                  {Object.entries(PAPER_CATEGORY_META).map(([key, meta]) => (
                    <label key={key} className="paper-color-row">
                      <input type="color" value={colors[key]} onChange={(event) => changeColor(key, event.target.value)} />
                      <span>{meta.label}</span>
                      <i style={{ background: colors[key] }} />
                    </label>
                  ))}
                </div>
                <p className="paper-hint">颜色保存在本机，重开应用仍生效。</p>
              </div>
            </aside>
          </div>

          {selection ? (
            <div
              className="paper-selbar"
              style={{ top: Math.max(56, selection.top - 46), left: Math.max(24, selection.left + selection.width / 2) }}
              onMouseDown={(event) => event.preventDefault()}
            >
              <button type="button" onClick={() => openNewMark("new")}>生词</button>

              <button type="button" onClick={() => openNewMark("writing")}>写作词汇</button>
              <span className="paper-selbar-sep" />
              <button type="button" onClick={openSentence}>长难句分析</button>
            </div>
          ) : null}

          {dialog ? (
            <PaperMarkDialog
              draft={dialog}
              busy={busy}
              error={dialogError}
              onClose={() => { setDialog(null); setDialogError(""); }}
              onSubmit={submitDialog}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

/* ------------------------------ 主页面 ------------------------------ */

function SentenceTab() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(null);
  const [draft, setDraft] = useState("");
  const [grade, setGrade] = useState(null);
  const [grading, setGrading] = useState(false);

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

  const open = (item) => { setActive(item); setDraft(""); setGrade(null); };
  const submit = async () => {
    if (!active || !draft.trim() || grading) return;
    setGrading(true);
    setGrade(null);
    try {
      const raw = await api()?.paper?.sentenceGrade?.({ sentenceId: active.id, userZh: draft.trim() });
      const data = raw?.data ?? raw;
      setGrade(data?.ok === false ? { error: data.message || "评分失败" } : data);
    } catch (err) {
      setGrade({ error: err?.message || "评分失败" });
    } finally {
      setGrading(false);
    }
  };

  return (
    <div className="tw-pane tw-sentence-tab">
      <div className="tw-sentence-tab-head">
        <strong>长难句</strong>
        <span className="tw-ed-tip">成分拆解 + 英译中练习（只自查，不写复习进度）</span>
      </div>
      <div className="tw-sentence-tab-body">
        {!loading && !items.length ? (
          <PaneEmpty
            icon="quote"
            title="还没有长难句"
            description="在真题卷阅读里选中句子并标记为「长难句」，之后就会出现在这里。"
          />
        ) : (
          <>
            <div className="tw-sentence-list">
              {loading ? <div className="tw-hint">加载中…</div> : null}
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`tw-sentence-item ${active?.id === item.id ? "is-on" : ""}`}
                  onClick={() => open(item)}
                >
                  <span className="tw-sentence-item-text">{String(item.text || "").slice(0, 90)}</span>
                  <span className="tw-sentence-item-meta">{item.paperTitle || ""} · {item.practiceCount ? `练过 ${item.practiceCount} 次` : "未练习"}</span>
                </button>
              ))}
            </div>
            <div className="tw-sentence-practice">
              {active ? (
                <>
                  <p className="tw-sentence-en">{active.text}</p>
                  <SentenceBreakdown text={active.text} autoRun />
                  <textarea className="tw-input tw-ed-textarea" rows={3} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="写下你的中文翻译" />
                  <div className="tw-sentence-actions">
                    <button type="button" className="tw-btn tw-btn-primary" disabled={grading || !draft.trim()} onClick={submit}>{grading ? "评分中…" : "AI 评分"}</button>
                  </div>
                  {grade ? (grade.error
                    ? <div className="tw-hint" style={{ color: "#b45309" }}>{grade.error}</div>
                    : <div className="tw-hint">得分：<b>{grade.score}</b> · {grade.comment || "—"}</div>) : null}
                </>
              ) : (
                <PaneEmpty
                  icon="quote"
                  title="选择一条长难句开始"
                  description="右侧会显示成分拆解，并可写下中文翻译让 AI 评分。"
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function StudyReviewPane({ stats, queue = [], loading = false, wrongCount = 0, onStartReview, onGoLearn, onOpenWrong }) {
  const due = Number(stats?.dueCount) || 0;
  const fresh = Number(stats?.newCount) || 0;
  const reviewedToday = Number(stats?.reviewedToday ?? stats?.reviewedQuestions) || 0;
  const learned = Number(stats?.learnedCount) || 0;
  const planned = Math.max(1, due + fresh);
  const progress = Math.min(100, Math.round((reviewedToday / planned) * 100));
  const preview = queue.slice(0, 12);
  const metric = (value, label, warn = false) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, padding: "10px 12px", borderRadius: 10, border: `1px solid ${warn ? "var(--danger-border)" : "var(--line)"}`, background: warn ? "var(--danger-soft)" : "var(--surface-soft)" }}>
      <b style={{ fontSize: 18, color: warn ? "var(--danger)" : "var(--text)" }}>{value}</b>
      <span style={{ fontSize: 11, color: "var(--muted)" }}>{label}</span>
    </div>
  );

  return (
    <div className="tw-pane tw-quiz-setup">
      <div className="tw-quiz-setup-card">
        <header className="tw-qs-head">
          <h2>学习与复习</h2>
          <p>今天到期 {due} 词、新词 {fresh} 词；已复习 {reviewedToday} 词，完成 {progress}%。</p>
        </header>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 10, margin: "4px 0 14px" }}>
          {metric(due, "到期")}
          {metric(fresh, "新词")}
          {metric(learned, "已掌握")}
          {metric(wrongCount, "错词", true)}
        </div>

        <section className="tw-qs-section">
          <div className="tw-qs-label">今日安排<span>优先复习到期，再学新词</span></div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button type="button" className="tw-btn tw-btn-primary" disabled={loading || !(due + fresh)} onClick={onStartReview}>
              {loading ? "正在读取队列…" : `开始复习（${Math.min(queue.length || due + fresh, 50)} 词）`}
            </button>
            <button type="button" className="tw-btn tw-btn-ghost" onClick={onGoLearn}>去观看单词学新词</button>
            <button type="button" className="tw-btn tw-btn-ghost" onClick={onOpenWrong}>复习错词本（{wrongCount}）</button>
          </div>
        </section>

        <section className="tw-qs-section">
          <div className="tw-qs-label">复习队列<span>来自 FSRS 调度，到期优先</span></div>
          {preview.length ? (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
              {preview.map((card) => (
                <li key={card.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", borderRadius: 8, background: "var(--surface-soft)", fontSize: 12 }}>
                  <span style={{ flexShrink: 0, fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 999, color: card.queueKind === "due" ? "var(--warning)" : "var(--info)", background: card.queueKind === "due" ? "var(--warning-soft)" : "var(--info-soft)" }}>
                    {card.queueKind === "due" ? "到期" : "新词"}
                  </span>
                  <b style={{ color: "var(--text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 180 }}>{card.focus_en}</b>
                  {card.hint_zh ? <em style={{ color: "var(--muted)", fontStyle: "normal", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>{card.hint_zh}</em> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="tw-qs-placeholder">{loading ? "正在读取…" : "当前没有待复习的卡片，去「观看单词」学习新词吧。"}</p>
          )}
        </section>
      </div>
    </div>
  );
}

export default function TranslationReview({ entry }) {
  const [mode, setMode] = useState(entry?.mode || "view");
  // 从今日待办等外部入口进来：按入口模式切页（同一模式重复点击也要生效，故看 at）
  useEffect(() => {
    if (!entry?.mode) return;
    setMode(entry.mode);
  }, [entry?.at, entry?.mode]);
  const [keymap, setKeymap] = useState(loadKeymap);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const [tags, setTags] = useState([]);
  const [queue, setQueue] = useState([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [cards, setCards] = useState([]);
  const [cardsLoading, setCardsLoading] = useState(false);
  const [browseTotal, setBrowseTotal] = useState(0);
  const [browseMoreBusy, setBrowseMoreBusy] = useState(false);
  const browseQueryRef = useRef("");
  const browseSearchTimer = useRef(0);
  const browseLimit = 200;
  const [deckId, setDeckId] = useState(() => readViewPositions().lastDeckId || "");
  const browseDeckRef = useRef(deckId || "all");
  const [viewIndex, setViewIndex] = useState(0);
  const [quizIndex, setQuizIndex] = useState(0);
  const [quizSession, setQuizSession] = useState(null);
  const [quizStarting, setQuizStarting] = useState(false);
  const [quizSetupError, setQuizSetupError] = useState("");
  const [quizAvailable, setQuizAvailable] = useState(0);
  const [quizCoverage, setQuizCoverage] = useState(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [paperJump, setPaperJump] = useState(null);

  const jumpToProvenance = useCallback((target) => {
    if (!target?.paperId) return;
    setPaperJump({ ...target, at: Date.now() });
    setMode("paper");
  }, []);

  const refreshMeta = useCallback(async () => {
    if (!api()) return;
    try {
      const [nextStats, nextDecks, nextTags] = await Promise.all([api().getStats(), api().listDecks(), api().listTags()]);
      setStats(nextStats);
      setDecks(nextDecks || []);
      setTags(nextTags || []);
    } catch (err) {
      setError(err?.message || "读取复习数据失败");
    }
  }, []);

  const loadQueue = useCallback(async () => {
    if (!api()) return;
    setQueueLoading(true);
    setError("");
    try {
      const response = await api().getQueue();
      const rows = response?.cards || [];
      setQueue(rows);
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
      setError(err?.message || "读取队列失败");
    } finally {
      setQueueLoading(false);
    }
  }, []);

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
      setQuizIndex(0);
    } catch (err) {
      setQuizSetupError(err?.message || "组题失败");
    } finally {
      setQuizStarting(false);
    }
  }, []);

  useEffect(() => {
    if (mode !== "quiz" || quizSession) return undefined;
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
  }, [mode, quizSession, loadQuizAvailable]);

  useEffect(() => {
    if (mode !== "quiz" && quizSession) {
      api()?.quiz?.abandon?.({ sessionId: quizSession.sessionId });
      setQuizSession(null);
      setQueue([]);
    }
  }, [mode]);

  const loadBrowse = useCallback(async (nextDeckId = "", options = {}) => {
    if (!api()) return;
    const keyword = options.keyword !== undefined ? options.keyword : browseQueryRef.current;
    const offset = Math.max(0, Number(options.offset) || 0);
    const append = Boolean(options.append);
    if (append) setBrowseMoreBusy(true);
    else setCardsLoading(true);
    setError("");
    try {
      const page = await api().listCardsPage({
        deckId: nextDeckId || undefined,
        keyword: keyword || undefined,
        limit: browseLimit,
        offset,
      });
      const rows = page?.cards || [];
      setBrowseTotal(Number(page?.total) || 0);
      if (append) {
        setCards((prev) => [...prev, ...rows]);
        return;
      }
      setCards(rows);
      browseDeckRef.current = nextDeckId || "all";
      const saved = readViewPositions()[nextDeckId || "all"];
      let nextIndex = 0;
      if (saved) {
        const found = rows.findIndex((item) => item.id === saved.cardId);
        if (found >= 0) {
          nextIndex = found;
        } else {
          const fallback = Number(saved.index);
          // 不钳到首屏末尾：若记忆位置在已加载页之后，保留原 index，交给自动补页加载（否则会停在 rose 等首屏最后一张）
          if (Number.isFinite(fallback)) nextIndex = Math.max(0, fallback);
        }
      }
      setViewIndex(nextIndex);
    } catch (err) {
      setError(err?.message || "读取词库失败");
    } finally {
      if (append) setBrowseMoreBusy(false);
      else setCardsLoading(false);
    }
  }, []);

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
    if (!browseTotal || cards.length >= browseTotal) return;
    if (viewIndex < cards.length - 3) return;
    loadBrowse(deckId, { offset: cards.length, append: true });
  }, [mode, viewIndex, cards.length, browseTotal, cardsLoading, browseMoreBusy, deckId, loadBrowse]);

  useEffect(() => {
    if (mode !== "view" || !cards.length) return;
    // 仅当 viewIndex 已在已加载范围内才保存，且保存真实 index；
    // 避免把「刚前进到尚未加载的下一页」钳成上一张（导致记忆停在 rose 等首屏最后一张）
    if (viewIndex < 0 || viewIndex >= cards.length) return;
    const card = cards[viewIndex];
    if (!card) return;
    const key = browseDeckRef.current || "all";
    if (key !== "all" && card.deck_id && card.deck_id !== key) return;
    writeViewPositions({ [key]: { cardId: card.id, index: viewIndex, updatedAt: Date.now() } });
  }, [mode, viewIndex, cards]);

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

  const toggleStar = useCallback(async (card) => {
    if (!api() || !card?.id) return;
    const next = !card.starred;
    try {
      const response = await api().setStar({ cardId: card.id, starred: next });
      const starred = Boolean(response?.starred ?? next);
      const patch = (list) => list.map((item) => (item.id === card.id ? { ...item, starred } : item));
      setCards(patch);
      setQueue(patch);
      refreshMeta();
    } catch (err) {
      setError(err?.message || "更新收藏失败");
    }
  }, [refreshMeta]);

  useEffect(() => {
    refreshMeta();
    loadQueue();
    loadBrowse(deckId);
  }, [refreshMeta, loadQueue, loadBrowse]);

  const planned = Math.max(1, (stats?.dueCount || 0) + (stats?.newCount || 0));
  const doneToday = stats?.reviewedQuestions ?? stats?.reviewedToday ?? 0;
  const progress = Math.min(100, Math.round((doneToday / planned) * 100));
  const isManage = mode === "library" || mode === "paper" || mode === "wrong" || mode === "import";
  // 小测不显示右侧词组序列，避免被试前看到同组其他答案。
  const hideInspector = isManage || mode === "quiz" || mode === "sentence" || mode === "writing" || mode === "review";

  const wrongCount = stats?.wrongCount || 0;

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
    setError("");
    if (next === "view") loadBrowse(deckId);
    if (next === "review") loadQueue();

    if (next === "library") refreshMeta();
  };

  // 学习复习：直接用 FSRS 队列（到期 + 新词）做一轮复习，逐卡 submitReview 更新调度与错词本
  const startQueueReview = async () => {
    let rows = queue;
    if (!rows.length) {
      try {
        const response = await api().getQueue();
        rows = response?.cards || [];
      } catch (err) {
        setError(err?.message || "读取复习队列失败");
        return;
      }
    }
    const cards = (rows || []).map((card) => ({ ...card, queueKind: card.queueKind || "due" }));
    if (!cards.length) return;
    setQueue(cards);
    setQuizSession({ sessionId: null, items: cards });
    setQuizIndex(0);
    setQuery("");
    setMode("quiz");
  };

  const startWrongPractice = (items) => {
    const cards = (items || []).map((card) => ({ ...card, queueKind: "wrong" }));
    setQueue(cards);
    setQuizSession({ sessionId: null, items: cards });
    setQuizIndex(0);
    setQuery("");
    setMode("quiz");
  };

  const afterImport = () => {
    refreshMeta();
    loadQueue();
    loadBrowse(deckId);
    setMode("view");
  };

  const startPaperReview = () => {
    refreshMeta();
    loadQueue();
    loadBrowse("");
    setMode("view");
  };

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
        onLoadMore: () => loadBrowse(deckId, { offset: cards.length, append: true }),
      };
    }
    return {
      title: "本组队列",
      count: queue.length,
      items: queue,
      index: quizIndex,
      onJump: setQuizIndex,
    };
  }, [mode, decks, deckId, cards, browseTotal, viewIndex, queue, quizIndex, loadBrowse]);

  if (!api()) {
    return (
      <div className="tw-page tw-page-error">
        <div className="tw-error">没有检测到英语学习插件接口，请确认应用已完整重启。</div>
      </div>
    );
  }

  return (
    <div className={`tw-page ${isManage ? "is-manage" : ""} ${mode === "quiz" ? "is-quiz" : ""}`}>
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
              onClick={() => switchMode(item.id)}
            >
              <span className="tw-nav-icon"><Icon name={item.icon} size={15} /></span>
              <span>{item.label}</span>
              {item.id === "wrong" && wrongCount > 0 ? <span className="tw-nav-badge is-warn">{wrongCount}</span> : null}
            </button>
          ))}
        </nav>

        <div className="tw-rail-foot">
          <div className="tw-progress"><i style={{ width: `${progress}%` }} /></div>
          <div className="tw-rail-nums">今日 {doneToday} / {planned}</div>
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

        {error ? <div className="tw-error tw-stage-error">{error}</div> : null}

        <div className={`tw-stage-body ${isManage ? "is-manage" : ""}`}>
          {mode === "review" ? (
            <StudyReviewPane
              stats={stats}
              queue={queue}
              loading={queueLoading}
              wrongCount={wrongCount}
              onStartReview={startQueueReview}
              onGoLearn={() => switchMode("view")}
              onOpenWrong={() => switchMode("wrong")}
            />
          ) : null}

          {mode === "view" ? (
            <BrowsePane cards={cards} index={viewIndex} setIndex={setViewIndex} loading={cardsLoading} onReload={() => loadBrowse(deckId)} onToggleStar={toggleStar} onJumpProvenance={jumpToProvenance} keymap={keymap} />
          ) : null}

          {mode === "quiz" ? (
            quizSession ? (
              <QuizPane
                queue={queue}
                index={quizIndex}
                setIndex={setQuizIndex}
                loading={false}
                onReload={() => { setQuizSession(null); setQueue([]); loadQuizAvailable(); }}
                onAnswered={refreshMeta}
              />
            ) : (
              <QuizSetup
                available={quizAvailable}
                coverage={quizCoverage}
                decks={decks}
                busy={quizStarting}
                error={quizSetupError}
                onStart={startQuiz}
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
            />
          ) : null}
          {mode === "wrong" ? <WrongPane decks={decks} onPractice={startWrongPractice} /> : null}
          {mode === "paper" ? <PaperPane onReview={startPaperReview} onLibraryChanged={refreshMeta} /> : null}
          {mode === "sentence" ? <SentenceTab /> : null}
          {mode === "import" ? <ImportPane onImported={afterImport} /> : null}
        </div>
        </main>
      ) : null}

      {/* 写作直接使用外层 Stage + Inspector 两栏，挖空面板才能落到最右侧空白区。 */}
      {mode === "writing" ? <WritingPane onOpenLibrary={() => switchMode("library")} /> : null}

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
        index={mode === "view" ? viewIndex : mode === "quiz" ? quizIndex : 0}
        total={mode === "view" ? cards.length : mode === "quiz" ? queue.length : 0}
        mode={mode}
        stats={stats}
        planned={planned}
        progress={progress}
      />
    </div>
  );
}
