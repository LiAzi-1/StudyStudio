import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import SentencePanel from "./SentencePanel.jsx";
import ZhPractice from "./ZhPractice.jsx";
import PaperFloatCard from "./PaperFloatCard.jsx";
import MarkDetail from "./MarkDetail.jsx";
import SentenceList from "./SentenceList.jsx";
import ContextMenu from "../../components/ui/ContextMenu.jsx";
import { repairSpacing, repairSpacingWithMap } from "../../../shared/paperSpacing.mjs";

const CATEGORY_META = {
  new: { label: "生词", className: "" },
  rare: { label: "熟词僻义", className: "is-rare" },
  writing: { label: "写作词汇", className: "is-writing" },
  read: { label: "阅读标记", className: "is-read" },
};

const READING_PREFS_KEY = "openexam:paper:readingPrefs";
const DEFAULT_READING_PREFS = { fontSize: 17, lineHeight: 1.85, width: 900 };

// 分屏占比：右侧题目栏占分屏容器的宽度比例，可拖动中间分隔条调节并持久化
const SPLIT_RATIO_KEY = "openexam:paper:splitRatio";
const DEFAULT_SPLIT_RATIO = 0.32;
const MIN_SPLIT_RATIO = 0.2;
const MAX_SPLIT_RATIO = 0.66;
const SPLIT_HANDLE_WIDTH = 12;

function clampSplitRatio(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_SPLIT_RATIO;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, numeric));
}

function readSplitRatio() {
  try {
    const raw = window.localStorage.getItem(SPLIT_RATIO_KEY);
    if (raw === null || raw === "") return DEFAULT_SPLIT_RATIO;
    return clampSplitRatio(raw);
  } catch {
    return DEFAULT_SPLIT_RATIO;
  }
}

function readReadingPrefs() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(READING_PREFS_KEY) || "{}");
    return {
      fontSize: [15, 17, 19, 21].includes(saved.fontSize) ? saved.fontSize : DEFAULT_READING_PREFS.fontSize,
      lineHeight: [1.6, 1.85, 2.1].includes(saved.lineHeight) ? saved.lineHeight : DEFAULT_READING_PREFS.lineHeight,
      width: [720, 900, 1100].includes(saved.width) ? saved.width : DEFAULT_READING_PREFS.width,
    };
  } catch {
    return { ...DEFAULT_READING_PREFS };
  }
}

function unwrap(response) {
  if (!response) throw new Error("试卷接口无响应");
  if (response.ok === false) {
    const error = new Error(response.message || response.code || "试卷操作失败");
    error.code = response.code;
    throw error;
  }
  return response.data ?? response;
}

const FLOATS_KEY_PREFIX = "openexam:paper:floats:";

function readSavedFloats(paperId) {
  try {
    const raw = JSON.parse(window.localStorage.getItem(`${FLOATS_KEY_PREFIX}${paperId}`) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => item && item.id && (item.markId || item.sentence?.id));
  } catch {
    return [];
  }
}

function writeSavedFloats(paperId, floats) {
  try {
    window.localStorage.setItem(`${FLOATS_KEY_PREFIX}${paperId}`, JSON.stringify(floats.map((panel) => ({
      id: panel.id,
      kind: panel.kind,
      markId: panel.markId || "",
      sentence: panel.sentence || null,
      initial: panel.initial,
    }))));
  } catch {
    /* 本地存储不可用时仅本次生效 */
  }
}

function paperApi() {
  return window.openexam?.translationReview?.paper;
}

function splitByLetters(text, letters, minCount) {
  const source = String(text || "").replace(/\s+/g, " ").trim();
  const pattern = new RegExp(`(?:^|\\s)([${letters}])\\s*\\)`, "g");
  const hits = [];
  let match = pattern.exec(source);
  while (match) {
    const start = match.index + (match[0].startsWith(" ") ? 1 : 0);
    hits.push({ letter: match[1], start });
    match = pattern.exec(source);
  }
  if (hits.length < minCount) return null;
  const head = source.slice(0, hits[0].start).trim();
  const items = hits.map((hit, index) => source
    .slice(hit.start, index + 1 < hits.length ? hits[index + 1].start : source.length)
    .trim());
  return { head, items };
}

function splitWordBank(text) {
  const source = String(text || "").replace(/\s+/g, " ").trim();
  if (/(?:^|\s)\d{2}\.\s*(?=[A-Z"“'‘(\[])/.test(source)) return null;
  const bank = splitByLetters(source, "A-O", 8);
  if (!bank) return null;
  const average = bank.items.reduce((sum, item) => sum + item.length, 0) / bank.items.length;
  if (average > 24) return null;
  return bank;
}

/** 空白规整（连续空白折叠为一个空格、首尾去空）并记录每个规整字符对应的原文起止下标。 */
function normalizeWithMap(text) {
  const source = String(text || "");
  let norm = "";
  const startAt = [];
  const endAt = [];
  let i = 0;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  while (i < source.length) {
    if (/\s/.test(source[i])) {
      let j = i;
      while (j < source.length && /\s/.test(source[j])) j += 1;
      if (j >= source.length) break;
      norm += " ";
      startAt.push(i);
      endAt.push(j);
      i = j;
    } else {
      norm += source[i];
      startAt.push(i);
      endAt.push(i + 1);
      i += 1;
    }
  }
  return { text: norm, startAt, endAt };
}

/**
 * 解析已规整文本里的题目，并给出题干/选项在该文本中的起止偏移（加上 base）。
 * 偏移用于把题目渲染节点映射回题目段原文，使题目栏也能划词标记并与单栏同步。
 */
function parseQuestionsWithOffsets(source, base = 0) {
  const text = String(source || "");
  const pattern = /(?:^|\s)(\d{2})\.\s*(?=[A-Z"“'‘(\[])/g;
  const starts = [];
  let match = pattern.exec(text);
  while (match) {
    starts.push({ number: match[1], start: match.index + (match[0].startsWith(" ") ? 1 : 0) });
    match = pattern.exec(text);
  }
  if (!starts.length) return null;

  const questions = [];
  for (let index = 0; index < starts.length; index += 1) {
    const begin = starts[index].start;
    const end = index + 1 < starts.length ? starts[index + 1].start : text.length;
    const chunk = text.slice(begin, end).trim();
    const optionPattern = /(?:^|\s)([A-D])\)/g;
    const optionStarts = [];
    let optionMatch = optionPattern.exec(chunk);
    while (optionMatch) {
      optionStarts.push({
        letter: optionMatch[1],
        start: optionMatch.index + (optionMatch[0].startsWith(" ") ? 1 : 0),
      });
      optionMatch = optionPattern.exec(chunk);
    }
    const stemLimit = optionStarts.length ? optionStarts[0].start : chunk.length;
    let stemStart = 3; // 跳过 "01." / "46."
    while (stemStart < stemLimit && /\s/.test(chunk[stemStart])) stemStart += 1;
    let stemEnd = stemLimit;
    while (stemEnd > stemStart && /\s/.test(chunk[stemEnd - 1])) stemEnd -= 1;
    if (stemEnd <= stemStart) continue;

    const options = new Map();
    optionStarts.forEach((option, optionIndex) => {
      const limit = optionIndex + 1 < optionStarts.length ? optionStarts[optionIndex + 1].start : chunk.length;
      let textStart = option.start + 2;
      while (textStart < limit && /\s/.test(chunk[textStart])) textStart += 1;
      let textEnd = limit;
      while (textEnd > textStart && /\s/.test(chunk[textEnd - 1])) textEnd -= 1;
      if (options.has(option.letter)) return;
      options.set(option.letter, {
        letter: option.letter,
        text: chunk.slice(textStart, textEnd),
        start: base + begin + textStart,
        end: base + begin + textEnd,
      });
    });
    questions.push({
      number: starts[index].number,
      stem: chunk.slice(stemStart, stemEnd),
      stemStart: base + begin + stemStart,
      stemEnd: base + begin + stemEnd,
      options: [...options.values()].sort((a, b) => a.letter.localeCompare(b.letter)),
    });
  }
  return questions.length ? questions : null;
}

function parseQuestions(text) {
  const source = String(text || "").replace(/\s+/g, " ").trim();
  const list = parseQuestionsWithOffsets(source, 0);
  if (!list) return null;
  return list.map((question) => ({
    number: question.number,
    stem: question.stem,
    options: question.options.map((option) => ({ letter: option.letter, text: option.text })),
  }));
}

/** 解析原始段落文本里的题目，并把题干/选项偏移映射回原始文本下标。 */
function parseQuestionsMapped(text) {
  const source = String(text || "");
  const norm = normalizeWithMap(source);
  const list = parseQuestionsWithOffsets(norm.text, 0);
  if (!list) return null;
  const mapStart = (index) => (index < norm.startAt.length ? norm.startAt[index] : source.length);
  const mapEnd = (start, end) => (end > start
    ? (end - 1 < norm.endAt.length ? norm.endAt[end - 1] : source.length)
    : mapStart(start));
  return list.map((question) => ({
    ...question,
    stemStart: mapStart(question.stemStart),
    stemEnd: mapEnd(question.stemStart, question.stemEnd),
    options: question.options.map((option) => ({
      ...option,
      start: mapStart(option.start),
      end: mapEnd(option.start, option.end),
    })),
  }));
}

function splitOptionContinuation(text) {
  const source = String(text || "").replace(/\s+/g, " ").trim();
  if (!/^[A-D]\)/.test(source)) return null;
  return splitByLetters(source, "A-D", 2);
}

function stripBlankUnderscore(text) {
  // 原卷填空位就是裸编号（26、29…），不加括号或横线；只清理 PDF 文字层残留的孤立下划线。
  return String(text).replace(/\s_(?=[A-Za-z])/g, " ");
}

function renderWithBlanks(text, blockLabel) {
  const source = stripBlankUnderscore(text);
  if (!/(?:section\s*a|part\s+[ivx\u2160-\u217f0-9]+)/i.test(String(blockLabel || ""))) {
    return source;
  }
  return source.split(/((?<!\d)(?:2[6-9]|3[0-5])(?!\d))/g).map((part, index) => (/^\d+$/.test(part)
    ? <span key={`blank-${index}`} className="paper-blank-no">{part}</span>
    : part));
}

function resolveMarkSegments(marks) {
  const rank = { phrase: 3, word: 2, sentence: 1 };
  const sorted = [...(marks || [])].sort((a, b) => (
    (rank[b.markKind] || 0) - (rank[a.markKind] || 0) || a.startOffset - b.startOffset
  ));
  const occupied = [];
  const segments = [];
  for (const mark of sorted) {
    let pieces = [[mark.startOffset, mark.endOffset]];
    for (const [start, end] of occupied) {
      const next = [];
      for (const [pieceStart, pieceEnd] of pieces) {
        if (pieceEnd <= start || pieceStart >= end) { next.push([pieceStart, pieceEnd]); continue; }
        if (pieceStart < start) next.push([pieceStart, start]);
        if (pieceEnd > end) next.push([end, pieceEnd]);
      }
      pieces = next;
    }
    for (const [start, end] of pieces) {
      if (end > start) segments.push({ mark, start, end });
    }
    occupied.push([mark.startOffset, mark.endOffset]);
  }
  return segments.sort((a, b) => a.start - b.start);
}

/**
 * 真题卷 PDF 双栏排版会把选项抽成 A、C、B、D 顺序，只对这种顺序纠正回 A、B、C、D；
 * 正常顺序（如 AI 出题的 A–D）保持原样，避免把选项打乱。
 */
function orderOptions(options) {
  if (!Array.isArray(options) || options.length !== 4) return options || [];
  if (options.map((option) => option.letter).join("") !== "ACBD") return options;
  const byLetter = new Map(options.map((option) => [option.letter, option]));
  return ["A", "B", "C", "D"].map((letter) => byLetter.get(letter));
}

function splitHeading(text) {
  const source = String(text || "").trim();
  const match = source.match(/^(Part\s+[ivx\u2160-\u217f0-9]+\s*(?:reading comprehension|listening comprehension|writing|translation)?|Section\s+[a-c](?=\s|$)|Passage\s+[a-z0-9]+)/i);
  if (!match) return null;
  const heading = match[0].replace(/\s+/g, " ").trim();
  const rest = source.slice(match[0].length).trim();
  return { heading, rest };
}

/** 题号展示：AI 文章的题号补零存储（01–05），展示时去掉前导 0；原卷题号（36）保持原样。 */
function displayQuestionNo(number) {
  const value = String(number ?? "").trim();
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || !/^\d+$/.test(value)) return value;
  return String(numeric);
}

function cleanInlineNoise(text) {
  return String(text || "")
    .replace(/\d*\s*·\s*[^·]{0,40}真题[^·]{0,40}\s*·\s*\d*\s*/g, " ")
    .replace(/(?:淘宝|天猫)\s*[：:]\s*[\u4e00-\u9fa5]{0,12}/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function splitArticleParagraph(text) {
  let rest = cleanInlineNoise(text).replace(/\s+/g, " ").trim();
  if (!rest) return [];
  const parts = [];
  const push = (kind, value) => {
    const v = String(value || "").trim();
    if (v) parts.push({ kind, text: v });
  };

  let match = rest.match(/^(Part\s+[ivx\u2160-\u217f0-9]+\s*(?:reading comprehension|listening comprehension|writing|translation)?)/i);
  if (match) {
    let heading = match[1];
    rest = rest.slice(match[1].length).trim();
    const minutes = rest.match(/^(\(\d+\s*minutes?\))/i);
    if (minutes) {
      heading = `${heading} ${minutes[1]}`;
      rest = rest.slice(minutes[1].length).trim();
    }
    push("heading", heading);
  }

  match = rest.match(/^(Section\s+[A-C])\b/i);
  if (match) { push("heading", match[1]); rest = rest.slice(match[1].length).trim(); }

  match = rest.match(/^(Passage\s+[A-Za-z0-9]+)\b/i);
  if (match) { push("heading", match[1]); rest = rest.slice(match[1].length).trim(); }

  match = rest.match(/^(Questions?\s+\d+\s*(?:to|-)\s*\d+\s+are based on [^.]*\.)/i);
  if (match) { push("note", match[1]); rest = rest.slice(match[1].length).trim(); }

  if (/^Directions?\s*:/i.test(rest)) {
    const marker = rest.search(/[A-O]\)(?=[A-Z])/);
    if (marker > 0) {
      const before = rest.slice(0, marker).trim();
      const lastDot = before.lastIndexOf(".");
      if (lastDot > 0) {
        push("note", before.slice(0, lastDot + 1));
        push("title", before.slice(lastDot + 1));
      } else {
        push("note", before);
      }
      rest = rest.slice(marker).trim();
    } else {
      push("note", rest);
      rest = "";
    }
  }

  if (rest) {
    const marker = rest.search(/[A-O]\)(?=[A-Z])/);
    if (marker > 0) {
      const before = rest.slice(0, marker).trim();
      if (before) {
        if (before.length >= 5 && before.length <= 140 && !/[.:;]$/.test(before)) push("title", before);
        else push("body", before);
      }
      rest = rest.slice(marker).trim();
    }
    const segments = rest.split(/(?=[A-O]\)(?=[A-Z]))/).map((segment) => segment.trim()).filter(Boolean);
    segments.forEach((segment) => push("body", segment));
  }

  return parts;
}

function splitLeadingOptions(text) {
  const source = String(text || "").replace(/\s+/g, " ").trim();
  if (!/^[A-D]\)/.test(source)) return null;
  const questionAt = source.match(/(?:^|\s)\d{2}\.\s*(?=[A-Z"“'‘(\[])/);
  const end = questionAt ? questionAt.index : source.length;
  const restRaw = source.slice(end);
  const restStart = end + (restRaw.length - restRaw.trimStart().length);
  const rest = restRaw.trim();
  const head = source.slice(0, end);
  const hits = [];
  const pattern = /(?:^|\s)([A-D])\s*\)/g;
  let match = pattern.exec(head);
  while (match) {
    hits.push({
      letter: match[1],
      at: match.index + (match[0].startsWith(" ") ? 1 : 0),
      after: match.index + match[0].length,
    });
    match = pattern.exec(head);
  }
  if (!hits.length) return null;
  const seen = new Set();
  const options = [];
  hits.forEach((hit, index) => {
    const limit = index + 1 < hits.length ? hits[index + 1].at : end;
    let textStart = hit.after;
    while (textStart < limit && /\s/.test(source[textStart])) textStart += 1;
    let textEnd = limit;
    while (textEnd > textStart && /\s/.test(source[textEnd - 1])) textEnd -= 1;
    if (seen.has(hit.letter)) return;
    seen.add(hit.letter);
    options.push({ letter: hit.letter, text: source.slice(textStart, textEnd), start: textStart, end: textEnd });
  });
  return options.length ? { options, rest, restStart } : null;
}

function buildPaperItems(paragraphs) {
  const items = [];
  let pending = null;
  const flush = () => {
    if (!pending) return;
    items.push({ type: "question", ...pending });
    pending = null;
  };
  // 选项条目带上所在段落与文本偏移（不可映射时为 null，仅用于展示）
  const optionEntry = (option, paragraph, usable) => ({
    text: option.text,
    start: usable && Number.isInteger(option.start) ? option.start : null,
    end: usable && Number.isInteger(option.end) ? option.end : null,
    paragraph: usable ? paragraph : null,
  });

  for (const paragraph of paragraphs) {
    // Section C 只是 Passage One/Two 的导语，不单独成块，也不单独展示。
    if (/^Section\s+C\b/i.test(String(paragraph.text || "").trim())) continue;
    const cleaned = cleanInlineNoise(paragraph.text);
    const norm = normalizeWithMap(paragraph.text);
    // 清洗后文本与规整文本一致时，解析出的偏移才能直接对应段落展示文本（用于划词标记）
    const aligned = cleaned === norm.text;
    let source = cleaned;
    const leading = splitLeadingOptions(source);
    if (leading && pending) {
      for (const option of leading.options) {
        if (!pending.options.has(option.letter)) pending.options.set(option.letter, optionEntry(option, paragraph, aligned));
      }
      source = leading.rest;
      if (pending.options.size >= 4) flush();
      if (!source) continue;
    }
    if (!source) continue;

    let questions = null;
    if (aligned) {
      const base = source === norm.text ? 0 : (leading && leading.rest === source ? leading.restStart : -1);
      if (base >= 0) questions = parseQuestionsWithOffsets(norm.text.slice(base), base);
    }
    if (!questions) questions = parseQuestions(source);
    if (questions) {
      flush();
      questions.forEach((question, index) => {
        const usable = aligned && Number.isInteger(question.stemStart) && Number.isInteger(question.stemEnd);
        const entry = {
          number: question.number,
          stem: question.stem,
          sourceIdx: paragraph.idx,
          stemParagraph: usable ? paragraph : null,
          stemStart: usable ? question.stemStart : null,
          stemEnd: usable ? question.stemEnd : null,
          options: new Map(question.options.map((option) => [option.letter, optionEntry(option, paragraph, usable)])),
        };
        if (index < questions.length - 1) items.push({ type: "question", ...entry });
        else pending = entry;
      });
      if (pending && pending.options.size >= 4) flush();
      continue;
    }

    if (pending) flush();
    items.push({ type: "paragraph", paragraph, sourceIdx: paragraph.idx });
  }
  flush();

  return items.map((item) => (item.type === "question"
    ? {
      ...item,
      options: [...item.options.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([letter, option]) => ({
          letter,
          text: option.text,
          start: option.start,
          end: option.end,
          paragraph: option.paragraph,
        })),
    }
    : item));
}

/**
 * 段落展示模型：展示文本用「PDF 丢空格修复」后的文本，库里存的标记偏移相对原文，
 * 这里用 rawToDisplay 映射到展示下标；选区落库前再用 displayToRaw 换算回原文下标。
 */
function decorateParagraph(paragraph) {
  const raw = String(paragraph.text || "");
  const { text, map, inverse } = repairSpacingWithMap(raw);
  if (text === raw) {
    return { ...paragraph, rawText: raw, text: raw, displayToRaw: null, marks: paragraph.marks || [] };
  }
  const marks = (paragraph.marks || []).map((mark) => {
    const start = Number(mark.startOffset);
    const end = Number(mark.endOffset);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > raw.length || end <= start) return mark;
    return { ...mark, startOffset: inverse[start], endOffset: inverse[end] };
  });
  return { ...paragraph, rawText: raw, text, displayToRaw: map, marks };
}

function selectionToRaw(paragraph, start, end) {
  const raw = paragraph.rawText ?? paragraph.text ?? "";
  const map = paragraph.displayToRaw;
  const max = paragraph.text.length;
  const clamp = (value) => Math.max(0, Math.min(Number(value) || 0, max));
  const rawStart = map ? map[clamp(start)] : clamp(start);
  const rawEnd = map ? map[clamp(end)] : clamp(end);
  return { start: rawStart, end: rawEnd, text: raw.slice(rawStart, rawEnd) };
}

export default function PaperReader({ paperId, targetParagraphId = "", targetExampleText = "" }) {
  const [overview, setOverview] = useState(null);
  const [section, setSection] = useState("reading");
  const [blockKey, setBlockKey] = useState("");
  const [paragraphs, setParagraphs] = useState([]);
  const [cursor, setCursor] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [sentenceTab, setSentenceTab] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [undoMark, setUndoMark] = useState(null);
  const [reExtracting, setReExtracting] = useState(false);
  const [activeMarkId, setActiveMarkId] = useState("");
  const [selection, setSelection] = useState(null);
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitRatio, setSplitRatio] = useState(readSplitRatio);
  const [splitDragging, setSplitDragging] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [figures, setFigures] = useState([]);
  const [floats, setFloats] = useState([]);
  const [practiceTarget, setPracticeTarget] = useState(null);
  const [practiceOpen, setPracticeOpen] = useState(false);
  const [flashId, setFlashId] = useState("");
  const [sentencesRefresh, setSentencesRefresh] = useState(0);
  const [readingPrefs, setReadingPrefs] = useState(readReadingPrefs);
  const [showReadingPrefs, setShowReadingPrefs] = useState(false);
  const [answers, setAnswers] = useState({});
  const [ghostWords, setGhostWords] = useState([]);
  const [answerPop, setAnswerPop] = useState(null);
  // 标记右键菜单：{ mark, x, y }
  const [markMenu, setMarkMenu] = useState(null);
  const openAnswer = (no, event) => {
    const a = answers[Number(no)];
    if (!a) return;
    const rect = event?.currentTarget?.getBoundingClientRect?.();
    const width = 300;
    const x = rect ? Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) : 40;
    const y = rect ? Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 200)) : 40;
    setAnswerPop({ no: Number(no), x, y });
  };
  const answerButton = (no, inline = false) => {
    if (!answers[Number(no)]) return inline ? <span key={`na-${no}`}>{no}</span> : null;
    return (
      <button
        key={`ab-${no}-${inline ? "i" : "q"}`}
        type="button"
        className={`paper-answer-btn${inline ? " is-inline" : ""}`}
        onClick={(event) => { event.stopPropagation(); openAnswer(no, event); }}
        title={`查看第 ${no} 题答案与解析`}
        aria-label={`查看第 ${no} 题答案与解析`}
      >
        {inline ? no : "答案"}
      </button>
    );
  };
  const readerRef = useRef(null);
  const questionPaneRef = useRef(null);
  const splitBodyRef = useRef(null);
  const splitDragCleanupRef = useRef(null);
  const loadMoreRef = useRef(null);
  const floatZRef = useRef(10200);
  const floatsPaperRef = useRef("");
  // 段落加载请求序号：切换章节/续载时丢弃过期响应，避免旧请求覆盖新内容
  const blockReqRef = useRef(0);
  // 展示层段落：修复 PDF 丢空格并映射标记偏移（见 decorateParagraph）
  const viewParagraphs = useMemo(() => paragraphs.map(decorateParagraph), [paragraphs]);

  useEffect(() => {
    if (!paperId) {
      setFloats([]);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      const saved = readSavedFloats(paperId);
      if (!saved.length) {
        if (!cancelled) setFloats([]);
        return;
      }
      const restored = [];
      for (const item of saved) {
        if (item.kind === "mark" && item.markId) {
          try {
            const data = unwrap(await paperApi().markInfo({ markId: item.markId }));
            if (data?.mark) restored.push({ ...item, mark: data.mark });
          } catch {
            /* 标记已删除则跳过 */
          }
        } else if (item.kind === "sentence" && item.sentence?.id) {
          restored.push(item);
        }
      }
      if (cancelled) return;
      if (!restored.length) {
        setFloats([]);
        return;
      }
      floatZRef.current += restored.length;
      setFloats(restored.map((item, index) => ({
        ...item,
        z: floatZRef.current - restored.length + index + 1,
      })));
    })();
    return () => { cancelled = true; };
  }, [paperId]);

  useEffect(() => {
    if (!paperId || !paperApi()?.answers) { setAnswers({}); return undefined; }
    let cancelled = false;
    (async () => {
      try {
        const data = unwrap(await paperApi().answers({ paperId }));
        const list = Array.isArray(data?.answers) ? data.answers : [];
        if (cancelled) return;
        const map = {};
        for (const a of list) map[a.questionNo] = a;
        setAnswers(map);
      } catch { /* 答案解析不可用则忽略 */ }
    })();
    return () => { cancelled = true; };
  }, [paperId]);

  useEffect(() => {
    if (!paperId || !paperApi()?.figures) { setFigures([]); return undefined; }
    let cancelled = false;
    (async () => {
      try {
        const data = unwrap(await paperApi().figures({ paperId }));
        const list = Array.isArray(data?.figures) ? data.figures : [];
        if (!cancelled) setFigures(list.filter((item) => item && item.data));
      } catch { /* 无插图或通道不可用则忽略 */ }
    })();
    return () => { cancelled = true; };
  }, [paperId]);

  useEffect(() => {
    if (!paperApi()?.markedWords) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const data = unwrap(await paperApi().markedWords());
        const list = Array.isArray(data?.words) ? data.words : [];
        if (!cancelled) setGhostWords(list);
      } catch { /* 忽略 */ }
    })();
    return () => { cancelled = true; };
  }, [paperId]);

  useEffect(() => {
    if (!paperId) return;
    if (floatsPaperRef.current !== paperId) {
      floatsPaperRef.current = paperId;
      return;
    }
    writeSavedFloats(paperId, floats);
  }, [floats, paperId]);

  // 选区工具条：点空白处或滚动正文/题目栏后收起，避免浮条停在旧位置
  useEffect(() => {
    if (!selection) return undefined;
    const onDown = (event) => {
      if (event.target?.closest?.(".paper-selbar, .paper-reader-scroll, .paper-question-pane-body")) return;
      setSelection(null);
    };
    const onScroll = () => setSelection(null);
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [selection]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SPLIT_RATIO_KEY, String(splitRatio));
    } catch { /* 本地存储不可用时仅本次生效 */ }
  }, [splitRatio]);

  useEffect(() => () => { splitDragCleanupRef.current?.(); }, []);

  useEffect(() => {
    if (!answerPop) return undefined;
    const onDown = (event) => {
      if (event.target?.closest?.(".paper-answer-pop, .paper-answer-btn")) return;
      setAnswerPop(null);
    };
    const onKey = (event) => { if (event.key === "Escape") setAnswerPop(null); };
    const onScroll = () => setAnswerPop(null);
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [answerPop]);

  useEffect(() => {
    if (!fullscreen) return undefined;
    document.body.classList.add("paper-fullscreen");
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      setFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.classList.remove("paper-fullscreen");
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [fullscreen]);

  const loadOverview = useCallback(async () => {
    try {
      const data = unwrap(await paperApi().overview({ paperId }));
      setOverview(data);
      const first = data.sectionCounts.find((item) => item.section === "reading") || data.sectionCounts[0];
      setSection(first?.section || "reading");
      setBlockKey("");
    } catch (err) {
      setError(err?.message || "读取试卷结构失败");
    }
  }, [paperId]);

  useEffect(() => { loadOverview(); }, [loadOverview]);

  const loadBlock = useCallback(async (targetSection, targetBlock, from, append) => {
    const token = ++blockReqRef.current;
    setBusy(true);
    setError("");
    try {
      const data = unwrap(await paperApi().block({
        paperId, section: targetSection, blockKey: targetBlock || "", cursor: from, limit: 40,
      }));
      // 期间用户已切换章节或触发新的加载：丢弃这次过期结果，防止旧内容覆盖/串段
      if (token !== blockReqRef.current) return;
      setParagraphs((prev) => (append ? [...prev, ...data.paragraphs] : data.paragraphs));
      setCursor(data.nextCursor || 0);
      setHasMore(Boolean(data.hasMore));
      setActiveMarkId("");
    } catch (err) {
      if (token === blockReqRef.current) setError(err?.message || "加载段落失败");
    } finally {
      if (token === blockReqRef.current) setBusy(false);
    }
  }, [paperId]);

  useEffect(() => {
    if (overview) loadBlock(section, blockKey, 0, false);
  }, [overview, section, blockKey, loadBlock]);

  // 长文接近底部时自动续载；按钮仍保留，方便触屏与键盘用户主动加载。
  useEffect(() => {
    const target = loadMoreRef.current;
    if (!target || !hasMore || busy || typeof IntersectionObserver === "undefined") return undefined;
    let requested = false;
    const observer = new IntersectionObserver((entries) => {
      if (requested || !entries.some((entry) => entry.isIntersecting)) return;
      requested = true;
      Promise.resolve(loadBlock(section, blockKey, cursor, true)).finally(() => { requested = false; });
    }, { rootMargin: "280px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, busy, cursor, section, blockKey, loadBlock]);

  useEffect(() => {
    if (!overview || !targetParagraphId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const data = unwrap(await paperApi().openAt({ paperId, paragraphId: targetParagraphId }));
        if (cancelled) return;
        setSection(data.section || "reading");
        setBlockKey(data.blockKey || "");
        setFlashId(targetParagraphId);
      } catch {
        setNotice("位置已变化，未能定位到原段落。");
      }
    })();
    return () => { cancelled = true; };
  }, [overview, targetParagraphId, paperId]);

  useEffect(() => {
    if (!flashId) return undefined;
    if (!paragraphs.some((paragraph) => paragraph.id === flashId)) {
      if (hasMore && !busy) loadBlock(section, blockKey, cursor, true);
      return undefined;
    }
    const target = readerRef.current?.querySelector(`[data-pid="${flashId}"]`);
    target?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    const timer = setTimeout(() => setFlashId(""), 2000);
    return () => clearTimeout(timer);
  }, [flashId, paragraphs, hasMore, busy, section, blockKey, cursor, loadBlock]);

  const refreshBlock = useCallback(() => loadBlock(section, blockKey, 0, false), [loadBlock, section, blockKey]);

  const updateReadingPrefs = (patch) => {
    const next = { ...readingPrefs, ...patch };
    setReadingPrefs(next);
    try { window.localStorage.setItem(READING_PREFS_KEY, JSON.stringify(next)); } catch { /* 本地存储不可用时仅本次生效 */ }
  };

  const reExtract = async () => {
    setReExtracting(true);
    setError("");
    setNotice("");
    try {
      unwrap(await paperApi().reExtract({ paperId }));
      setNotice("已按最新规则重新提取，分区已更新。");
      await loadOverview();
    } catch (err) {
      setError(err?.message || "重新提取失败");
    } finally {
      setReExtracting(false);
    }
  };

  const startSplitDrag = (event) => {
    if (event.button !== 0 || !splitBodyRef.current) return;
    event.preventDefault();
    const body = splitBodyRef.current;
    const rect = body.getBoundingClientRect();
    const applyFromX = (clientX) => {
      const width = rect.width;
      if (width <= 0) return;
      const raw = rect.right - clientX - SPLIT_HANDLE_WIDTH / 2;
      const minRight = 260;
      const minLeft = 300;
      const right = Math.max(minRight, Math.min(width - minLeft - SPLIT_HANDLE_WIDTH, raw));
      setSplitRatio(Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, right / width)));
    };
    applyFromX(event.clientX);
    setSplitDragging(true);
    document.body.classList.add("is-split-dragging");
    const onMove = (ev) => {
      ev.preventDefault();
      applyFromX(ev.clientX);
    };
    const cleanup = () => {
      setSplitDragging(false);
      document.body.classList.remove("is-split-dragging");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      splitDragCleanupRef.current = null;
    };
    const onUp = () => cleanup();
    splitDragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const onSplitHandleKey = (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? 0.02 : -0.02;
    setSplitRatio((value) => Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, value + delta)));
  };

  const captureSelection = () => {
    if (!readerRef.current && !questionPaneRef.current) return;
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
    // 正文区与分屏题目栏都可以划词：题目文本节点同样带 data-pid + data-base（题目段内的偏移起点）
    const inReader = Boolean(readerRef.current?.contains(startPara));
    const inQuestionPane = Boolean(questionPaneRef.current?.contains(startPara));
    if (!startPara || startPara !== endPara || (!inReader && !inQuestionPane)) {
      setSelection(null);
      return;
    }
    const paragraph = viewParagraphs.find((item) => item.id === startPara.dataset.pid);
    const raw = range.toString();
    const needle = raw.trim();
    if (!paragraph || !needle) {
      setSelection(null);
      return;
    }
    // 同一段落可能拆成多段渲染（小标题 / 导语 / 多个正文段），data-base 是该分段在整段文本里的起点
    const base = Math.max(0, Number(startPara.dataset.base) || 0);
    const pre = range.cloneRange();
    pre.selectNodeContents(startPara);
    pre.setEnd(range.startContainer, range.startOffset);
    let start = base + pre.toString().length + (raw.length - raw.trimStart().length);
    let end = start + needle.length;
    if (paragraph.text.slice(start, end) !== needle) {
      // DOM 内含内联标签/幽灵词会导致偏移错位：优先从选中位置附近回退查找，避免命中第一处而非所选处
      let at = paragraph.text.indexOf(needle, Math.max(base, start - 2));
      if (at < 0) at = paragraph.text.indexOf(needle, base);
      if (at < 0) at = paragraph.text.indexOf(needle);
      if (at < 0) {
        setSelection(null);
        return;
      }
      start = at;
      end = at + needle.length;
    }
    // 展示文本上的选区换算回原文偏移：标记/长难句按原文落库，库里文本与偏移才一致
    const target = selectionToRaw(paragraph, start, end);
    const rect = range.getBoundingClientRect();
    setSelection({
      paragraphId: paragraph.id,
      text: target.text,
      displayText: needle,
      start: target.start,
      end: target.end,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left + rect.width / 2,
    });
  };

  const clearSelection = () => {
    setSelection(null);
    window.getSelection?.()?.removeAllRanges?.();
  };

  const addWordMark = async (category) => {
    if (!selection) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = unwrap(await paperApi().markAdd({
        paperId,
        paragraphId: selection.paragraphId,
        text: selection.text,
        start: selection.start,
        end: selection.end,
        category,
      }));
      const markText = repairSpacing(data.mark?.text || selection.text || selection.displayText || "");
      const kind = data.mark?.markKind || "word";
      const messages = [];
      if (kind === "sentence") messages.push(`已记录长难句「${markText}」`);
      else if (category === "read") messages.push(`已标记「${markText}」为阅读标记（不记入词库）`);
      else messages.push(`已标记「${markText}」为${CATEGORY_META[category].label}`);
      if (data.autoLinked) messages.push("已加入词库");
      if (data.corrected) messages.push(`已自动修正 ${data.corrected.from} → ${data.corrected.to}`);
      else if (data.suggestions?.length) {
        const candidates = data.suggestions[0]?.candidates?.slice(0, 3).map((item) => item.word) || [];
        if (candidates.length) messages.push(`未收录，可能是 ${candidates.join(" / ")}`);
      }
      setUndoMark(data.corrected ? { markId: data.mark.id, from: data.corrected.from, to: data.corrected.to } : null);
      setNotice(`${messages.join("，")}。`);
      clearSelection();
      await refreshBlock();
    } catch (err) {
      setError(err?.message || "标记失败，请重新选择");
    } finally {
      setBusy(false);
    }
  };

  const revertCorrection = async () => {
    if (!undoMark) return;
    setBusy(true);
    setError("");
    try {
      unwrap(await paperApi().markRevert({ markId: undoMark.markId }));
      setNotice("已恢复原文标记。");
      setUndoMark(null);
      await refreshBlock();
    } catch (err) {
      setError(err?.message || "撤销失败");
    } finally {
      setBusy(false);
    }
  };

  // 右键菜单：改分类 / 删除标记。改分类同步更新标记与已入词库卡片，刷新后高亮颜色随之变化。
  const changeMarkCategory = async (mark, category) => {
    if (!mark || mark.category === category) { setMarkMenu(null); return; }
    setMarkMenu(null);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      unwrap(await paperApi().markUpdateCategory({ markId: mark.id, category }));
      setNotice(`已改为「${CATEGORY_META[category]?.label || category}」。`);
      await refreshBlock();
    } catch (err) {
      setError(err?.message || "修改分类失败");
    } finally {
      setBusy(false);
    }
  };

  const deleteMark = async (mark) => {
    if (!mark) { setMarkMenu(null); return; }
    setMarkMenu(null);
    const prompt = mark.category === "read"
      ? `删除阅读标记「${repairSpacing(mark.text)}」？`
      : `删除「${repairSpacing(mark.text)}」的标记？卡片与例句会保留。`;
    if (!window.confirm?.(prompt)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      unwrap(await paperApi().markRemove({ markId: mark.id }));
      setNotice("标记已删除，卡片与例句保留。");
      await refreshBlock();
    } catch (err) {
      setError(err?.message || "删除标记失败");
    } finally {
      setBusy(false);
    }
  };

  // 右键菜单项：分类切换（当前分类打勾）+ 删除
  const markMenuItems = (() => {
    if (!markMenu?.mark) return [];
    const mark = markMenu.mark;
    const isSentence = mark.markKind === "sentence";
    const items = [];
    if (!isSentence) {
      for (const key of ["new", "rare", "writing", "read"]) {
        items.push({
          key: `cat-${key}`,
          label: `${mark.category === key ? "✓ " : "　"}${CATEGORY_META[key].label}`,
          onClick: () => changeMarkCategory(mark, key),
        });
      }
      items.push({ type: "separator" });
    }
    items.push({ key: "open", label: "打开详情", onClick: () => openMarkFloat(mark, { clientX: markMenu.x, clientY: markMenu.y }) });
    items.push({
      key: "del",
      label: isSentence ? "删除勾画" : "删除标记",
      danger: true,
      onClick: () => deleteMark(mark),
    });
    return items;
  })();

  const addSentenceMark = async () => {
    if (!selection) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = unwrap(await paperApi().sentenceMark({
        paperId,
        paragraphId: selection.paragraphId,
        start: selection.start,
        end: selection.end,
      }));
      setNotice(data.reused ? "该长难句已记录，已增加一次勾画。" : "已记录长难句，可在侧栏解析。");
      clearSelection();
      setSentencesRefresh((value) => value + 1);
      await refreshBlock();
    } catch (err) {
      setError(err?.message || "勾画长难句失败");
    } finally {
      setBusy(false);
    }
  };

  const onMarkSaved = async () => {
    setNotice("已加入词库，可在观看 / 小测中复习。");
    await refreshBlock();
  };

  const onMarkRemoved = async () => {
    setNotice("标记已删除，卡片与例句保留。");
    await refreshBlock();
  };

  const resolveFloatMark = (panel) => viewParagraphs
    .flatMap((paragraph) => paragraph.marks || [])
    .find((mark) => mark.id === panel.markId) || panel.mark || null;

  const raiseFloat = (id) => {
    floatZRef.current += 1;
    setFloats((prev) => prev.map((panel) => (panel.id === id ? { ...panel, z: floatZRef.current } : panel)));
  };

  const closeFloat = (id) => setFloats((prev) => prev.filter((panel) => panel.id !== id));

  const openFloat = (panel) => {
    setFloats((prev) => {
      const existing = prev.find((item) => item.id === panel.id);
      floatZRef.current += 1;
      if (existing) {
        return prev.map((item) => (item.id === panel.id ? { ...item, z: floatZRef.current } : item));
      }
      const index = prev.length;
      return [...prev, {
        ...panel,
        z: floatZRef.current,
        initial: {
          x: Math.max(16, Math.min(window.innerWidth - 380, (panel.x ?? window.innerWidth - 400) - index * 18)),
          y: Math.max(70, Math.min(window.innerHeight - 240, (panel.y ?? 110) + index * 18)),
          w: panel.w || 360,
          h: panel.h || 420,
        },
      }];
    });
  };

  const openMarkFloat = (mark, event) => {
    if (mark.markKind === "sentence" && mark.sentenceId) {
      openSentenceFloat({ id: mark.sentenceId, text: mark.text });
      return;
    }
    openFloat({
      id: `mark-${mark.id}`,
      kind: "mark",
      markId: mark.id,
      mark,
      x: event?.clientX ? event.clientX + 18 : undefined,
      y: event?.clientY ? event.clientY - 30 : undefined,
    });
  };

  const openSentenceFloat = (sentence) => {
    const id = sentence?.id || sentence?.sentenceId;
    if (!id) return;
    openFloat({
      id: `sentence-${id}`,
      kind: "sentence",
      sentence: { id, text: sentence.text || "" },
      x: window.innerWidth - 540,
      y: 80,
      w: 520,
      h: 600,
    });
  };

  const activeMark = viewParagraphs
    .flatMap((paragraph) => paragraph.marks || [])
    .find((mark) => mark.id === activeMarkId) || null;

  const allMarks = viewParagraphs.flatMap((paragraph) => paragraph.marks || []);

  const ghostPattern = (() => {
    const list = Array.isArray(ghostWords) ? ghostWords.filter(Boolean) : [];
    if (!list.length) return null;
    const escaped = list.slice().sort((a, b) => b.length - a.length)
      .map((word) => String(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    try { return new RegExp(`\\b(?:${escaped.join("|")})\\b`, "gi"); } catch { return null; }
  })();

  const renderGhost = (text, blockLabel) => {
    const source = String(text || "");
    if (!ghostPattern || !source) return renderWithBlanks(source, blockLabel);
    const nodes = [];
    let last = 0;
    let match;
    ghostPattern.lastIndex = 0;
    while ((match = ghostPattern.exec(source))) {
      if (match[0].length === 0) { ghostPattern.lastIndex += 1; continue; }
      if (match.index > last) nodes.push(<React.Fragment key={`gt${last}`}>{renderWithBlanks(source.slice(last, match.index), blockLabel)}</React.Fragment>);
      nodes.push(<span key={`gh${match.index}`} className="paper-ghost-mark">{match[0]}</span>);
      last = match.index + match[0].length;
    }
    if (!nodes.length) return renderWithBlanks(source, blockLabel);
    if (last < source.length) nodes.push(<React.Fragment key="gttail">{renderWithBlanks(source.slice(last), blockLabel)}</React.Fragment>);
    return nodes;
  };

  const renderBody = (text, blockLabel) => {
    const source = String(text || "");
    if (!Object.keys(answers).length) return renderGhost(source, blockLabel);
    // 选词填空：文中裸数字 26–35 即空格编号，渲染为可点答案按钮
    const pattern = /(^|[\s(（])(2[6-9]|3[0-5])(?=[A-Za-z\s.,;:)]|$)/g;
    const nodes = [];
    let last = 0;
    let match;
    while ((match = pattern.exec(source))) {
      const no = Number(match[2]);
      const numStart = match.index + match[1].length;
      if (!answers[no]) continue;
      if (numStart > last) nodes.push(<React.Fragment key={`bt${numStart}`}>{renderGhost(source.slice(last, numStart), blockLabel)}</React.Fragment>);
      nodes.push(answerButton(no, true));
      last = numStart + match[2].length;
    }
    if (!nodes.length) return renderGhost(source, blockLabel);
    if (last < source.length) nodes.push(<React.Fragment key="bt-tail">{renderGhost(source.slice(last), blockLabel)}</React.Fragment>);
    return nodes;
  };

  // 段落标号（A) / B) …）渲染为独立标签，DOM 文本与展示文本等长，选区偏移不受影响
  const renderLeadBody = (text, blockLabel) => {
    const source = String(text || "");
    const lead = /^([A-O])\)(?=[A-Z])/.exec(source);
    if (!lead) return renderBody(source, blockLabel);
    return (
      <>
        <span className="paper-para-tag">{lead[1]})</span>
        {renderBody(source.slice(2), blockLabel)}
      </>
    );
  };

  // 渲染 [from, to) 区间：命中的标记渲染为可点高亮，其余走 renderBody（幽灵词 / 空格编号）
  const renderMarkRange = (paragraph, from, to, withLead = false) => {
    const text = paragraph.text;
    const marks = (paragraph.marks || []).filter((mark) => (
      mark.startOffset >= 0 && mark.endOffset <= text.length && mark.endOffset > mark.startOffset
      && mark.endOffset > from && mark.startOffset < to
    ));
    const segments = resolveMarkSegments(marks);
    const nodes = [];
    let position = from;
    for (const segment of segments) {
      const start = Math.max(segment.start, from);
      const end = Math.min(segment.end, to);
      if (end <= start) continue;
      if (start > position) {
        const chunk = text.slice(position, start);
        nodes.push(position === 0 && withLead
          ? <React.Fragment key={`lead-${start}`}>{renderLeadBody(chunk, paragraph.blockLabel)}</React.Fragment>
          : renderBody(chunk, paragraph.blockLabel));
      }
      const { mark } = segment;
      const kind = ["word", "phrase", "sentence"].includes(mark.markKind) ? mark.markKind : "word";
      nodes.push(
        <span
          key={`${mark.id}-${start}`}
          className={`paper-mark is-${kind} ${mark.category === "read" ? "is-read" : ""} ${mark.cardId ? "is-linked" : ""} ${activeMarkId === mark.id ? "is-active" : ""}`}
          role="button"
          tabIndex={0}
          onClick={(event) => { event.stopPropagation(); setActiveMarkId(mark.id); openMarkFloat(mark, event); }}
          onKeyDown={(event) => { if (event.key === "Enter") { setActiveMarkId(mark.id); openMarkFloat(mark); } }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setActiveMarkId(mark.id);
            setMarkMenu({ mark, x: event.clientX, y: event.clientY });
          }}
        >
          {text.slice(start, end)}
        </span>,
      );
      position = end;
    }
    if (position < to) {
      const chunk = text.slice(position, to);
      nodes.push(position === 0 && withLead ? renderLeadBody(chunk, paragraph.blockLabel) : renderBody(chunk, paragraph.blockLabel));
    }
    return nodes;
  };

  const renderMarkedText = (paragraph) => {
    const segments = resolveMarkSegments((paragraph.marks || []).filter((mark) => (
      mark.startOffset >= 0 && mark.endOffset <= paragraph.text.length && mark.endOffset > mark.startOffset
    )));
    if (!segments.length) {
      if (paragraph.id === flashId && targetExampleText) {
        const example = [targetExampleText, repairSpacing(targetExampleText)]
          .find((candidate) => candidate && paragraph.text.includes(candidate));
        const at = example ? paragraph.text.indexOf(example) : -1;
        if (at >= 0) {
          return (
            <>
              {renderLeadBody(paragraph.text.slice(0, at), paragraph.blockLabel)}
              <mark className="paper-example-hl">{example}</mark>
              {renderBody(paragraph.text.slice(at + example.length), paragraph.blockLabel)}
            </>
          );
        }
      }
      return renderLeadBody(paragraph.text, paragraph.blockLabel);
    }
    return renderMarkRange(paragraph, 0, paragraph.text.length, true);
  };

  // 选词填空词库：两列网格（PDF 原文就是 A|I、B|J 两列），字母与单词分开排版；
  // 词库里已有的标记照常高亮可点，所以按区间渲染而不是整段纯文本。
  const renderWordBank = (paragraph, head = "") => {
    const text = paragraph.text;
    const pattern = /(?:^|\s)([A-O])\s*\)/g;
    const items = [];
    let match;
    while ((match = pattern.exec(text))) {
      const letterAt = match.index + match[0].indexOf(match[1]);
      let wordStart = match.index + match[0].length;
      while (wordStart < text.length && /\s/.test(text[wordStart])) wordStart += 1;
      items.push({ letter: match[1], letterAt, wordStart });
    }
    if (!items.length) return renderBody(text, paragraph.blockLabel);
    return (
      <>
        {head ? <p className="paper-para is-note">{head}</p> : null}
        <div className="paper-wordbank" role="list">
          {items.map((item, index) => {
            const nextAt = index + 1 < items.length ? items[index + 1].letterAt : text.length;
            let wordEnd = nextAt;
            while (wordEnd > item.wordStart && /\s/.test(text[wordEnd - 1])) wordEnd -= 1;
            return (
              <span key={`${item.letter}-${index}`} className="paper-wordbank-item" role="listitem">
                <b className="paper-wordbank-letter">{item.letter})</b>
                {" "}
                <span className="paper-wordbank-word">
                  {wordEnd > item.wordStart ? renderMarkRange(paragraph, item.wordStart, wordEnd) : null}
                  {index + 1 < items.length ? " " : ""}
                </span>
              </span>
            );
          })}
        </div>
      </>
    );
  };

  // 题目文本片段（题干/选项）：带 data-pid + data-base 时按题目段偏移渲染，支持标记高亮与划词；
  // 否则退回纯文本渲染（历史数据 / 文本无法对齐时）。
  const renderQuestionPart = (paragraph, start, end, fallbackText, blockLabel, className) => {
    const usable = paragraph
      && Number.isInteger(start) && Number.isInteger(end)
      && start >= 0 && end > start && end <= paragraph.text.length;
    if (usable) {
      return (
        <span className={className} data-pid={paragraph.id} data-base={start}>
          {renderMarkRange(paragraph, start, end)}
        </span>
      );
    }
    return <span className={className}>{renderGhost(fallbackText, blockLabel)}</span>;
  };

  const renderQuestionBlock = (question, blockLabel, keyPrefix = "q") => {
    const stemParagraph = question.stemParagraph || null;
    return (
      <div key={`${keyPrefix}-${question.number}`} className="paper-question">
        <div className="paper-question-stem">
          <span className="paper-q-no">{displayQuestionNo(question.number)}.</span>
          {" "}
          {renderQuestionPart(stemParagraph, question.stemStart, question.stemEnd, question.stem, blockLabel, "paper-question-text")}
          {answerButton(question.number)}
        </div>
        {question.options.length ? (
          <div className="paper-options">
            {orderOptions(question.options).map((option) => (
              <span key={option.letter} className="paper-option">
                <b className="paper-option-letter">{option.letter})</b>
                {" "}
                {renderQuestionPart(option.paragraph || null, option.start, option.end, option.text, blockLabel, "paper-option-text")}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const renderParagraphBody = (paragraph) => {
    const bank = splitWordBank(paragraph.text);
    if (bank) return renderWordBank(paragraph, bank.head);
    if ((paragraph.marks || []).length) return renderMarkedText(paragraph);

    const heading = splitHeading(paragraph.text);
    if (heading) {
      return (
        <>
          <strong className="paper-heading">{heading.heading}</strong>
          {heading.rest ? <> {renderGhost(heading.rest, paragraph.blockLabel)}</> : null}
        </>
      );
    }

    const questions = parseQuestionsMapped(paragraph.text);
    if (questions) {
      return (
        <div className="paper-questions">
          {questions.map((question) => renderQuestionBlock({
            ...question,
            stemParagraph: paragraph,
            options: question.options.map((option) => ({ ...option, paragraph })),
          }, paragraph.blockLabel))}
        </div>
      );
    }

    const continuation = splitOptionContinuation(paragraph.text);
    if (continuation) {
      return (
        <div className="paper-options paper-options-continuation">
          {continuation.items.map((item, index) => <React.Fragment key={index}>{renderGhost(item, paragraph.blockLabel)}</React.Fragment>)}
        </div>
      );
    }

    return renderBody(paragraph.text, paragraph.blockLabel);
  };

  const paperItems = useMemo(() => buildPaperItems(viewParagraphs), [viewParagraphs]);

  // 插图：按段落 idx 插在对应段落之前（idx 对应正文段落序号；超出末尾的放在最后）
  const displayItems = useMemo(() => {
    if (!figures.length) return paperItems;
    const byIdx = new Map();
    for (const figure of figures) {
      const idx = Number(figure.idx);
      if (!Number.isFinite(idx)) continue;
      const list = byIdx.get(idx) || [];
      list.push(figure);
      byIdx.set(idx, list);
    }
    const keys = [...byIdx.keys()].sort((a, b) => a - b);
    const emitted = new Set();
    const out = [];
    const emitUpTo = (idx) => {
      for (const key of keys) {
        if (emitted.has(key) || key > idx) continue;
        emitted.add(key);
        for (const figure of byIdx.get(key) || []) out.push({ type: "figure", figure });
      }
    };
    for (const item of paperItems) {
      const idx = Number(item.sourceIdx);
      if (Number.isFinite(idx)) emitUpTo(idx);
      out.push(item);
    }
    emitUpTo(Number.POSITIVE_INFINITY);
    return out;
  }, [paperItems, figures]);

  // 分屏：左侧正文、右侧题目并排；当前分区没有题目时退回单栏
  const questionItems = useMemo(() => displayItems.filter((item) => item.type === "question"), [displayItems]);
  const articleItems = useMemo(() => displayItems.filter((item) => item.type !== "question"), [displayItems]);
  const splitActive = splitOpen && questionItems.length > 0;

  const renderDisplayItem = (item, index) => {
    if (item.type === "figure") {
      const figure = item.figure;
      return (
        <figure key={figure.id || `fig-${index}`} className="paper-figure">
          <img
            src={figure.data}
            alt=""
            style={Number(figure.width) > 0 ? { width: `${Number(figure.width)}px` } : undefined}
          />
        </figure>
      );
    }
    if (item.type === "question" && item.options.length) {
      return renderQuestionBlock(item, "", `q${index}`);
    }
    if (item.type === "question") {
      return (
        <p key={`q-${item.number}-${index}`} className="paper-para paper-para-question">
          <span className="paper-q-no">{displayQuestionNo(item.number)}.</span>
          {" "}
          {renderQuestionPart(item.stemParagraph, item.stemStart, item.stemEnd, item.stem, "", "paper-question-text")}
          {answerButton(item.number)}
        </p>
      );
    }
    const paragraph = item.paragraph;
    // 选词填空词库：整段渲染为词表网格，不再被按正文拆成十几行（已有标记照常高亮）
    const bank = splitWordBank(paragraph.text);
    if (bank && !bank.head) {
      return (
        <div key={paragraph.id} className={`paper-para paper-para-bank ${flashId === paragraph.id ? "is-flash" : ""}`} data-pid={paragraph.id}>
          {renderWordBank(paragraph)}
        </div>
      );
    }
    if (!(paragraph.marks || []).length) {
      const parts = splitArticleParagraph(paragraph.text);
      if (parts.length) {
        // 每个分段都标出它在整段文本里的起点：拆成多段后每段都能划词，偏移按整段算
        let partCursor = 0;
        const placed = parts.map((part) => {
          const at = paragraph.text.indexOf(part.text, partCursor);
          if (at < 0) return { ...part, base: -1 };
          partCursor = at + part.text.length;
          return { ...part, base: at };
        });
        return (
          <React.Fragment key={paragraph.id}>
            {placed.map((part, partIndex) => (
              <p
                key={`${paragraph.id}-${partIndex}`}
                className={`paper-para ${part.kind === "heading" ? "is-heading" : ""} ${part.kind === "title" ? "is-title" : ""} ${part.kind === "note" ? "is-note" : ""} ${part.kind === "body" ? "is-body" : ""} ${flashId === paragraph.id ? "is-flash" : ""}`}
                data-pid={part.base >= 0 ? paragraph.id : undefined}
                data-base={part.base >= 0 ? part.base : undefined}
              >
                {part.kind === "heading" || part.kind === "title"
                  ? <strong className="paper-heading">{part.text}</strong>
                  : renderLeadBody(part.text, paragraph.blockLabel)}
              </p>
            ))}
          </React.Fragment>
        );
      }
    }
    return (
      <p
        key={item.paragraph.id}
        className={`paper-para ${flashId === item.paragraph.id ? "is-flash" : ""}`}
        data-pid={item.paragraph.id}
      >
        {renderParagraphBody(item.paragraph)}
      </p>
    );
  };

  if (error && !overview) return <div className="tw-error">{error}</div>;
  if (!overview) return <div className="paper-loading">读取结构…</div>;

  const paper = overview.paper || {};

  // 全屏阅读：portal 到 body，避免被宿主容器的 transform 限制 fixed 定位
  const content = (
    <div className={`paper-reader ${fullscreen ? "is-fullscreen" : ""} ${splitActive ? "is-split" : ""}`}>
      <div className="paper-reader-bar">
        {fullscreen ? <strong className="paper-reader-bar-title">{paper.title || "阅读"}</strong> : null}
        <span className="tw-spacer" />
        {splitOpen && !splitActive && !sentenceTab ? (
          <span className="tw-muted paper-reader-notice">本分区暂无题目，无法分屏</span>
        ) : null}
        {notice ? (
          <span className="tw-muted paper-reader-notice" role="status">
            {notice}
            {undoMark ? (
              <button type="button" className="paper-link-btn" style={{ marginLeft: 6 }} onClick={revertCorrection}>
                撤销
              </button>
            ) : null}
          </span>
        ) : null}
        <button
          type="button"
          className="tw-btn tw-btn-ghost"
          aria-pressed={sentenceTab}
          onClick={() => setSentenceTab((value) => !value)}
        >
          {sentenceTab ? "返回阅读" : "长难句库"}
        </button>
        <button
          type="button"
          className={`tw-btn tw-btn-ghost ${splitOpen ? "is-on" : ""}`}
          aria-pressed={splitOpen}
          title="左侧读文章，右侧看题目"
          onClick={() => setSplitOpen((value) => !value)}
        >
          分屏
        </button>
        <button
          type="button"
          className={`tw-btn tw-btn-ghost ${fullscreen ? "is-on" : ""}`}
          aria-pressed={fullscreen}
          onClick={() => setFullscreen((value) => !value)}
        >
          {fullscreen ? "退出全屏" : "全屏"}
        </button>
        <button
          type="button"
          className="tw-btn tw-btn-ghost"
          aria-expanded={showReadingPrefs}
          onClick={() => setShowReadingPrefs((value) => !value)}
        >
          阅读设置
        </button>
      </div>

      {error ? <div className="tw-error" role="alert">{error}</div> : null}

      {showReadingPrefs ? (
        <div className="paper-reading-prefs" aria-label="阅读设置">
          <div className="paper-pref-group">
            <span>字号</span>
            <button type="button" className="tw-btn" aria-label="减小字号" disabled={readingPrefs.fontSize <= 15} onClick={() => updateReadingPrefs({ fontSize: readingPrefs.fontSize - 2 })}>A−</button>
            <strong>{readingPrefs.fontSize}px</strong>
            <button type="button" className="tw-btn" aria-label="增大字号" disabled={readingPrefs.fontSize >= 21} onClick={() => updateReadingPrefs({ fontSize: readingPrefs.fontSize + 2 })}>A＋</button>
          </div>
          <label className="paper-pref-group">
            <span>行距</span>
            <select value={readingPrefs.lineHeight} onChange={(event) => updateReadingPrefs({ lineHeight: Number(event.target.value) })}>
              <option value={1.6}>紧凑</option>
              <option value={1.85}>标准</option>
              <option value={2.1}>宽松</option>
            </select>
          </label>
          <label className="paper-pref-group">
            <span>栏宽</span>
            <select value={readingPrefs.width} onChange={(event) => updateReadingPrefs({ width: Number(event.target.value) })}>
              <option value={720}>窄栏</option>
              <option value={900}>标准</option>
              <option value={1100}>宽栏</option>
            </select>
          </label>
          <button type="button" className="tw-btn tw-btn-ghost" onClick={() => updateReadingPrefs(DEFAULT_READING_PREFS)}>恢复默认</button>
          <button type="button" className="tw-btn tw-btn-ghost" disabled={reExtracting} onClick={reExtract}>
            {reExtracting ? "重新提取中…" : "重新提取"}
          </button>
          <span className="tw-muted">仅影响阅读，不改变原文与标记位置</span>
        </div>
      ) : null}

      {!sentenceTab ? (
        <div
          className="paper-reader-body"
          ref={splitBodyRef}
          style={splitActive ? {
            "--split-left": `${(1 - splitRatio).toFixed(4)}fr`,
            "--split-right": `${splitRatio.toFixed(4)}fr`,
          } : undefined}
        >
          <div className="paper-reader-main">
            <div
              className="paper-reader-scroll"
              ref={readerRef}
              onMouseUp={captureSelection}
              style={{ maxWidth: splitActive ? "none" : readingPrefs.width, fontSize: readingPrefs.fontSize, lineHeight: readingPrefs.lineHeight }}
            >
              {(splitActive ? articleItems : displayItems).map(renderDisplayItem)}
              {!(splitActive ? articleItems : displayItems).length ? <div className="paper-side-empty">该分区暂无可读段落。</div> : null}
            </div>

            <div className="paper-load-row" ref={loadMoreRef}>
              {hasMore ? (
                <button type="button" className="tw-btn" onClick={() => loadBlock(section, blockKey, cursor, true)} disabled={busy}>
                  {busy ? "加载中…" : "加载更多"}
                </button>
              ) : null}
            </div>
          </div>

          {splitActive ? (
            <>
              <div
                className={`paper-split-handle${splitDragging ? " is-dragging" : ""}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="拖动调节文章与题目栏宽度"
                aria-valuenow={Math.round(splitRatio * 100)}
                aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
                aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
                tabIndex={0}
                title="拖动调节左右占比，双击恢复默认"
                onMouseDown={startSplitDrag}
                onDoubleClick={() => setSplitRatio(DEFAULT_SPLIT_RATIO)}
                onKeyDown={onSplitHandleKey}
              />
              <aside className="paper-question-pane" aria-label="题目">
                <div className="paper-question-pane-head">
                  <strong>题目</strong>
                  <span className="tw-muted">{questionItems.length} 题</span>
                </div>
                <div className="paper-question-pane-body" ref={questionPaneRef} onMouseUp={captureSelection}>
                  {questionItems.map((item, index) => (item.options.length ? renderQuestionBlock(item, "", `sq${index}`) : (
                    <div key={`sq-${item.number}-${index}`} className="paper-question">
                      <div className="paper-question-stem">
                        <span className="paper-q-no">{displayQuestionNo(item.number)}.</span>
                        {" "}
                        {renderQuestionPart(item.stemParagraph, item.stemStart, item.stemEnd, item.stem, "", "paper-question-text")}
                        {answerButton(item.number)}
                      </div>
                    </div>
                  )))}
                </div>
              </aside>
            </>
          ) : null}
        </div>
      ) : null}

      {sentenceTab ? (
        <div className="paper-reader-body">
          <div className="paper-sentence-library">
            <SentenceList
              paperId=""
              refreshToken={sentencesRefresh}
              onOpen={(sentence) => openSentenceFloat(sentence)}
              onPractice={(sentence) => { setPracticeTarget(sentence); setPracticeOpen(true); }}
            />
          </div>
        </div>
      ) : null}

      {selection && section === "reading" ? createPortal((
        <div
          className="paper-selbar"
          style={{
            top: Math.max(12, Math.min(window.innerHeight - 56, selection.top - 52)),
            left: Math.max(150, Math.min(window.innerWidth - 150, selection.left)),
          }}
          role="toolbar"
          aria-label="勾画操作"
          onMouseDown={(event) => event.preventDefault()}
        >
          <button type="button" disabled={busy} onClick={() => addWordMark("new")}>生词</button>
          <button type="button" disabled={busy} onClick={() => addWordMark("rare")}>熟词僻义</button>
          <button type="button" disabled={busy} onClick={() => addWordMark("writing")}>写作词汇</button>
          <button type="button" disabled={busy} onClick={() => addWordMark("read")}>阅读标记</button>
          <span className="paper-selbar-sep" />
          <button type="button" disabled={busy} onClick={addSentenceMark}>长难句</button>
        </div>
      ), document.body) : null}

      {floats.map((panel) => (
        <PaperFloatCard
          key={panel.id}
          id={panel.id}
          title={panel.kind === "mark" ? "标记详情" : "长难句解析"}
          initial={panel.initial}
          z={panel.z}
          onFocus={() => raiseFloat(panel.id)}
          onClose={() => closeFloat(panel.id)}
        >
          {panel.kind === "mark" ? (
            <MarkDetail
              mark={resolveFloatMark(panel)}
              onSaved={onMarkSaved}
              onChanged={async () => { setNotice("已更新标记分类。"); await refreshBlock(); }}
              onRemoved={async () => { await onMarkRemoved(); closeFloat(panel.id); }}
              onOpenSentence={openSentenceFloat}
            />
          ) : (
            <SentencePanel sentence={panel.sentence} onClose={() => closeFloat(panel.id)} embedded />
          )}
        </PaperFloatCard>
      ))}

      {answerPop && section === "reading" ? createPortal((
        <div
          className="paper-answer-pop"
          style={{ left: answerPop.x, top: answerPop.y }}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="paper-answer-pop-head">
            <strong>第 {answerPop.no} 题</strong>
            <span style={{ flex: 1 }} />
            <button type="button" aria-label="关闭" className="paper-answer-pop-close" onClick={() => setAnswerPop(null)}>×</button>
          </div>
          <div className="paper-answer-pop-body">
            <div>答案：<b className="paper-answer-pop-key">{answers[answerPop.no]?.answer}</b></div>
            {answers[answerPop.no]?.analysis
              ? <div className="paper-answer-pop-analysis">解析：{answers[answerPop.no].analysis}</div>
              : <div className="tw-hint">暂无解析</div>}
            {answers[answerPop.no]?.needsReview ? <div className="tw-hint">待核对</div> : null}
          </div>
        </div>
      ), document.body) : null}

      {practiceOpen ? (
        <div
          className="tr-drawer-mask"
          onClick={(event) => { if (event.target === event.currentTarget) setPracticeOpen(false); }}
        >
          <ZhPractice
            paperId={paperId}
            initialSentence={practiceTarget}
            onClose={() => setPracticeOpen(false)}
          />
        </div>
      ) : null}

      {markMenu ? (
        <ContextMenu
          open
          x={markMenu.x}
          y={markMenu.y}
          items={markMenuItems}
          onClose={() => setMarkMenu(null)}
        />
      ) : null}

    </div>
  );

  return fullscreen ? createPortal(content, document.body) : content;
}