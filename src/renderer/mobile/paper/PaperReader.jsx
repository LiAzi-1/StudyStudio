import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import PaperSidebar from "./PaperSidebar.jsx";
import SentencePanel from "./SentencePanel.jsx";
import ZhPractice from "./ZhPractice.jsx";
import PaperFloatCard from "./PaperFloatCard.jsx";
import MarkDetail from "./MarkDetail.jsx";
import SentenceList from "./SentenceList.jsx";

const CATEGORY_META = {
  new: { label: "生词", className: "" },
  rare: { label: "熟词僻义", className: "is-rare" },
  writing: { label: "写作词汇", className: "is-writing" },
};

const READING_PREFS_KEY = "openexam:paper:readingPrefs";
const DEFAULT_READING_PREFS = { fontSize: 17, lineHeight: 1.85, width: 900 };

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
  if (/(?:^|\s)\d{2}\.(?=[A-Z])/.test(source)) return null;
  const bank = splitByLetters(source, "A-O", 8);
  if (!bank) return null;
  const average = bank.items.reduce((sum, item) => sum + item.length, 0) / bank.items.length;
  if (average > 24) return null;
  return bank;
}

function parseQuestions(text) {
  const source = String(text || "").replace(/\s+/g, " ").trim();
  const pattern = /(?:^|\s)(\d{2})\.(?=[A-Z])/g;
  const starts = [];
  let match = pattern.exec(source);
  while (match) {
    starts.push({ number: match[1], start: match.index + (match[0].startsWith(" ") ? 1 : 0) });
    match = pattern.exec(source);
  }
  if (!starts.length) return null;

  const questions = [];
  for (let index = 0; index < starts.length; index += 1) {
    const begin = starts[index].start;
    const end = index + 1 < starts.length ? starts[index + 1].start : source.length;
    const chunk = source.slice(begin, end).trim();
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
    const stem = chunk
      .slice(0, optionStarts.length ? optionStarts[0].start : chunk.length)
      .replace(/^\d{2}\.\s*/, "")
      .trim();
    if (!stem) continue;

    const options = new Map();
    optionStarts.forEach((option, optionIndex) => {
      const optionText = chunk
        .slice(option.start + 2, optionIndex + 1 < optionStarts.length ? optionStarts[optionIndex + 1].start : chunk.length)
        .trim();
      if (!options.has(option.letter)) options.set(option.letter, optionText);
    });
    questions.push({
      number: starts[index].number,
      stem,
      options: [...options.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([letter, optionText]) => ({ letter, text: optionText })),
    });
  }
  return questions.length ? questions : null;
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

function orderOptions(options) {
  if (!Array.isArray(options) || options.length !== 4) return options || [];
  const rank = { A: 0, C: 1, B: 2, D: 3 };
  return options.slice().sort((a, b) => (rank[a.letter] ?? 9) - (rank[b.letter] ?? 9));
}

function splitHeading(text) {
  const source = String(text || "").trim();
  const match = source.match(/^(Part\s+[ivx\u2160-\u217f0-9]+\s*(?:reading comprehension|listening comprehension|writing|translation)?|Section\s+[a-c](?=\s|$)|Passage\s+[a-z0-9]+)/i);
  if (!match) return null;
  const heading = match[0].replace(/\s+/g, " ").trim();
  const rest = source.slice(match[0].length).trim();
  return { heading, rest };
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
  const questionAt = source.match(/(?:^|\s)\d{2}\.(?=[A-Z])/);
  const end = questionAt ? questionAt.index : source.length;
  const head = source.slice(0, end).trim();
  const rest = source.slice(end).trim();
  const parsed = splitByLetters(head, "A-D", 1);
  if (!parsed) return null;
  const options = parsed.items.map((item) => {
    const match = item.match(/^([A-D])\s*\)\s*([\s\S]*)$/);
    return match ? { letter: match[1], text: match[2].trim() } : null;
  }).filter(Boolean);
  return options.length ? { options, rest } : null;
}

function buildPaperItems(paragraphs) {
  const items = [];
  let pending = null;
  const flush = () => {
    if (!pending) return;
    items.push({ type: "question", ...pending });
    pending = null;
  };

  for (const paragraph of paragraphs) {
    // Section C 只是 Passage One/Two 的导语，不单独成块，也不单独展示。
    if (/^Section\s+C\b/i.test(String(paragraph.text || "").trim())) continue;
    let source = cleanInlineNoise(paragraph.text);
    const leading = splitLeadingOptions(source);
    if (leading && pending) {
      for (const option of leading.options) {
        if (!pending.options.has(option.letter)) pending.options.set(option.letter, option.text);
      }
      source = leading.rest;
      if (pending.options.size >= 4) flush();
      if (!source) continue;
    }
    if (!source) continue;

    const questions = parseQuestions(source);
    if (questions) {
      flush();
      questions.forEach((question, index) => {
        const entry = {
          number: question.number,
          stem: question.stem,
          options: new Map(question.options.map((option) => [option.letter, option.text])),
        };
        if (index < questions.length - 1) items.push({ type: "question", ...entry });
        else pending = entry;
      });
      if (pending && pending.options.size >= 4) flush();
      continue;
    }

    if (pending) flush();
    items.push({ type: "paragraph", paragraph });
  }
  flush();

  return items.map((item) => (item.type === "question"
    ? {
      ...item,
      options: [...item.options.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([letter, text2]) => ({ letter, text: text2 })),
    }
    : item));
}

export default function PaperReader({ paperId, targetParagraphId = "", targetExampleText = "" }) {
  const [overview, setOverview] = useState(null);
  const [section, setSection] = useState("reading");
  const [blockKey, setBlockKey] = useState("");
  const [paragraphs, setParagraphs] = useState([]);
  const [cursor, setCursor] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [reviewItems, setReviewItems] = useState([]);
  const [showReview, setShowReview] = useState(false);
  const [sentenceTab, setSentenceTab] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [undoMark, setUndoMark] = useState(null);
  const [reExtracting, setReExtracting] = useState(false);
  const [activeMarkId, setActiveMarkId] = useState("");
  const [selection, setSelection] = useState(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [activeSentence, setActiveSentence] = useState(null);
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
        style={{
          padding: inline ? "0 4px" : "1px 8px",
          marginLeft: inline ? 0 : 6,
          fontSize: inline ? 11 : 12,
          lineHeight: 1.6,
          color: "#1d4ed8",
          background: "#eef2ff",
          border: "1px solid #c7d2fe",
          borderRadius: 6,
          cursor: "pointer",
        }}
      >
        {inline ? no : "答案"}
      </button>
    );
  };
  const readerRef = useRef(null);
  const sideToggleRef = useRef(null);
  const loadMoreRef = useRef(null);
  const floatZRef = useRef(100);
  const floatsPaperRef = useRef("");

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

  useEffect(() => {
    if (!sideOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      setSideOpen(false);
      sideToggleRef.current?.focus?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sideOpen]);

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
    setBusy(true);
    setError("");
    try {
      const data = unwrap(await paperApi().block({
        paperId, section: targetSection, blockKey: targetBlock || "", cursor: from, limit: 40,
      }));
      setParagraphs((prev) => (append ? [...prev, ...data.paragraphs] : data.paragraphs));
      setCursor(data.nextCursor || 0);
      setHasMore(Boolean(data.hasMore));
      setActiveMarkId("");
    } catch (err) {
      setError(err?.message || "加载段落失败");
    } finally {
      setBusy(false);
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

  const openReview = async () => {
    try {
      const data = unwrap(await paperApi().reviewList({ paperId }));
      setReviewItems(data.items || []);
      setShowReview(true);
    } catch (err) {
      setError(err?.message || "读取提取报告失败");
    }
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

  const changeSection = async (paragraphId, next) => {
    try {
      unwrap(await paperApi().reviewUpdate({ paperId, paragraphId, section: next }));
      setReviewItems((prev) => prev.map((item) => (item.paragraphId === paragraphId
        ? { ...item, section: next, needsReview: 0 }
        : item)));
    } catch (err) {
      setError(err?.message || "修改分区失败");
    }
  };

  const captureSelection = () => {
    if (!readerRef.current) return;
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
    const paragraph = paragraphs.find((item) => item.id === startPara.dataset.pid);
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
      text: needle,
      start,
      end,
      top: rect.top,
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
      const markText = data.mark?.text || selection.text;
      const kind = data.mark?.markKind || "word";
      const messages = [];
      if (kind === "sentence") messages.push(`已记录长难句「${markText}」`);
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

  const resolveFloatMark = (panel) => paragraphs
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

  const activeMark = paragraphs
    .flatMap((paragraph) => paragraph.marks || [])
    .find((mark) => mark.id === activeMarkId) || null;

  const allMarks = paragraphs.flatMap((paragraph) => paragraph.marks || []);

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
      nodes.push(<span key={`gh${match.index}`} className="paper-ghost-mark" style={{ color: "#b8b8b8" }}>{match[0]}</span>);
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

  const renderMarkedText = (paragraph) => {
    const marks = (paragraph.marks || []).filter((mark) => (
      mark.startOffset >= 0 && mark.endOffset <= paragraph.text.length && mark.endOffset > mark.startOffset
    ));
    const segments = resolveMarkSegments(marks);
    if (!segments.length) {
      if (paragraph.id === flashId && targetExampleText) {
        const at = paragraph.text.indexOf(targetExampleText);
        if (at >= 0) {
          return (
            <>
              {renderBody(paragraph.text.slice(0, at), paragraph.blockLabel)}
              <mark className="paper-example-hl">{targetExampleText}</mark>
              {renderBody(paragraph.text.slice(at + targetExampleText.length), paragraph.blockLabel)}
            </>
          );
        }
      }
      return renderGhost(paragraph.text, paragraph.blockLabel);
    }
    const nodes = [];
    let position = 0;
    for (const segment of segments) {
      const { mark, start, end } = segment;
      if (start > position) nodes.push(renderBody(paragraph.text.slice(position, start), paragraph.blockLabel));
      const kind = ["word", "phrase", "sentence"].includes(mark.markKind) ? mark.markKind : "word";
      nodes.push(
        <span
          key={`${mark.id}-${start}`}
          className={`paper-mark is-${kind} ${mark.cardId ? "is-linked" : ""} ${activeMarkId === mark.id ? "is-active" : ""}`}
          role="button"
          tabIndex={0}
          onClick={(event) => { event.stopPropagation(); setActiveMarkId(mark.id); openMarkFloat(mark, event); }}
          onKeyDown={(event) => { if (event.key === "Enter") { setActiveMarkId(mark.id); openMarkFloat(mark); } }}
        >
          {paragraph.text.slice(start, end)}
        </span>,
      );
      position = end;
    }
    if (position < paragraph.text.length) nodes.push(renderBody(paragraph.text.slice(position), paragraph.blockLabel));
    return nodes;
  };

  const renderParagraphBody = (paragraph) => {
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

    const bank = splitWordBank(paragraph.text);
    if (bank) {
      return (
        <div className="paper-wordbank">
          {bank.items.map((item, index) => <React.Fragment key={index}>{renderGhost(item, paragraph.blockLabel)}</React.Fragment>)}
        </div>
      );
    }

    const questions = parseQuestions(paragraph.text);
    if (questions) {
      return (
        <div className="paper-questions">
          {questions.map((question) => (
            <div key={question.number} className="paper-question">
              <div className="paper-question-stem"><span className="paper-q-no">{question.number}.</span> {renderGhost(question.stem, paragraph.blockLabel)}</div>
              <div className="paper-options">
                {orderOptions(question.options).map((option) => (
                  <span key={option.letter} className="paper-option">{option.letter}) {renderGhost(option.text, paragraph.blockLabel)}</span>
                ))}
              </div>
            </div>
          ))}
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

  const paperItems = buildPaperItems(paragraphs);

  if (error && !overview) return <div className="tw-error">{error}</div>;
  if (!overview) return <div className="paper-loading">读取结构…</div>;

  const paper = overview.paper || {};
  const allSections = overview.sectionCounts || [];
  const sections = allSections.filter((item) => item.section === "reading"
    || (item.section === "writing" && item.n > 0));
  const listeningCount = allSections.find((item) => item.section === "listening")?.n || 0;
  const active = allSections.find((item) => item.section === section);

  return (
    <div className="paper-reader">
      <div className="paper-extract-bar">
        <span className={`tw-chip ${paper.extractStatus === "ready" ? "is-new" : "is-warn"}`}>
          提取：{paper.extractStatus === "ready" ? "完整" : "待确认"}
        </span>
        {listeningCount ? <span className="tw-muted">听力 {listeningCount} 段（不展示）</span> : null}
        <span className="tw-spacer" />
        {notice ? (
          <span className="tw-muted" role="status">
            {notice}
            {undoMark ? (
              <button type="button" className="paper-link-btn" style={{ marginLeft: 6 }} onClick={revertCorrection}>
                撤销
              </button>
            ) : null}
          </span>
        ) : null}
        {section === "reading" ? (
          <button type="button" ref={sideToggleRef} className="tw-btn tw-btn-ghost paper-side-toggle" onClick={() => setSideOpen(true)}>
            标记与句子（{allMarks.length}）
          </button>
        ) : null}
        <button type="button" className="tw-btn tw-btn-ghost" aria-expanded={showReadingPrefs} onClick={() => setShowReadingPrefs((value) => !value)}>
          阅读设置
        </button>

        <button type="button" className="tw-btn tw-btn-ghost" disabled={reExtracting} onClick={reExtract}>
          {reExtracting ? "重新提取中…" : "重新提取"}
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
          <span className="tw-muted">仅影响阅读，不改变原文与标记位置</span>
        </div>
      ) : null}

      <div className="paper-section-tabs">
        {sections.map((item) => (
          <button
            key={item.section}
            type="button"
            className={`paper-section-tab ${!sentenceTab && section === item.section ? "active" : ""}`}
            onClick={() => { setSentenceTab(false); setSection(item.section); setBlockKey(""); }}
          >
            {item.section === "reading" ? "阅读" : "写作"}
            <span>{item.n}</span>
          </button>
        ))}
        <button
          type="button"
          className={`paper-section-tab ${sentenceTab ? "active" : ""}`}
          onClick={() => setSentenceTab(true)}
        >
          长难句
          <span>库</span>
        </button>
      </div>

      {!sentenceTab && section === "writing" ? (
        <div className="paper-writing-placeholder">
          <strong>写作 · 后续开放</strong>
          <span>本区暂不展开题面，可在后续版本练习写作。</span>
        </div>
      ) : null}

      {!sentenceTab && section === "listening" ? (
        <div className="paper-writing-placeholder">
          <strong>听力 · 本期不展示</strong>
          <span>听力正文将在后续版本单独实现。</span>
        </div>
      ) : null}

      {section === "reading" && !sentenceTab ? (
        <div className="paper-reader-body">
          <div>
            {overview.blocks?.length ? (
              <div className="paper-block-row">
                {overview.blocks.filter((block) => block.section === "reading").map((block) => (
                  <button
                    key={block.blockKey}
                    type="button"
                    className={`paper-block-chip ${blockKey === block.blockKey ? "active" : ""}`}
                    onClick={() => setBlockKey(block.blockKey)}
                  >
                    {block.blockLabel || block.blockKey}
                  </button>
                ))}
                <button type="button" className={`paper-block-chip ${blockKey ? "" : "active"}`} onClick={() => setBlockKey("")}>全部块</button>
              </div>
            ) : null}

            <div
              className="paper-reader-scroll"
              ref={readerRef}
              onMouseUp={captureSelection}
              style={{ maxWidth: readingPrefs.width, fontSize: readingPrefs.fontSize, lineHeight: readingPrefs.lineHeight }}
            >
              {paperItems.map((item, index) => {
                if (item.type === "question" && item.options.length) {
                  return (
                    <div key={`q-${item.number}-${index}`} className="paper-question">
                      <div className="paper-question-stem"><span className="paper-q-no">{item.number}.</span> {item.stem}</div>
                      <div className="paper-options">
                        {orderOptions(item.options).map((option) => (
                          <span key={option.letter} className="paper-option">{option.letter}) {option.text}</span>
                        ))}
                      </div>
                      {answerButton(item.number)}
                    </div>
                  );
                }
                if (item.type === "question") {
                  return (
                    <p key={`q-${item.number}-${index}`} className="paper-para">
                      <span className="paper-q-no">{item.number}.</span> {item.stem}
                      {answerButton(item.number)}
                    </p>
                  );
                }
                const paragraph = item.paragraph;
                if (!(paragraph.marks || []).length) {
                  const parts = splitArticleParagraph(paragraph.text);
                  if (parts.length) {
                    return (
                      <React.Fragment key={paragraph.id}>
                        {parts.map((part, partIndex) => (
                          <p
                            key={`${paragraph.id}-${partIndex}`}
                            className={`paper-para ${part.kind === "heading" ? "is-heading" : ""} ${part.kind === "title" ? "is-title" : ""} ${part.kind === "note" ? "is-note" : ""} ${flashId === paragraph.id ? "is-flash" : ""}`}
                            data-pid={partIndex === parts.length - 1 ? paragraph.id : undefined}
                          >
                            {part.kind === "heading" || part.kind === "title"
                              ? <strong className="paper-heading">{part.text}</strong>
                              : renderBody(part.text, paragraph.blockLabel)}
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
              })}
              {!paperItems.length ? <div className="paper-side-empty">该分区暂无可读段落。</div> : null}
            </div>

            <div className="paper-load-row" ref={loadMoreRef}>
              <span className="tw-muted">已加载 {paragraphs.length} / {active?.n ?? paragraphs.length}</span>
              {hasMore ? (
                <button type="button" className="tw-btn" onClick={() => loadBlock(section, blockKey, cursor, true)} disabled={busy}>
                  {busy ? "加载中…" : "加载更多（40 段）"}
                </button>
              ) : null}
            </div>
          </div>

          {sideOpen ? (
            <PaperSidebar
              paperId={paperId}
              marks={allMarks}
              activeMark={activeMark}
              open={sideOpen}
              sentencesRefresh={sentencesRefresh}
              onSelect={(mark) => { setActiveMarkId(mark.id); openMarkFloat(mark); }}
              onSaved={onMarkSaved}
              onRemoved={onMarkRemoved}
              onChanged={async () => { await refreshBlock(); }}
              onOpenSentence={(sentence) => openSentenceFloat(sentence)}
              onStartPractice={(sentence) => { setPracticeTarget(sentence || null); setPracticeOpen(true); }}
              onClose={() => setSideOpen(false)}
            />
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

      {selection && section === "reading" ? (
        <div
          className="paper-selbar"
          style={{
            top: Math.max(64, selection.top - 48),
            left: Math.max(210, Math.min(window.innerWidth - 210, selection.left)),
          }}
          role="toolbar"
          aria-label="勾画操作"
          onMouseDown={(event) => event.preventDefault()}
        >
          <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={() => addWordMark("new")}>生词</button>
          <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={() => addWordMark("rare")}>熟词僻义</button>
          <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={() => addWordMark("writing")}>写作词汇</button>
          <span className="paper-selbar-sep" />
          <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={addSentenceMark}>长难句</button>
        </div>
      ) : null}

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
              onChanged={async () => { await refreshBlock(); }}
              onRemoved={async () => { await onMarkRemoved(); closeFloat(panel.id); }}
              onOpenSentence={openSentenceFloat}
            />
          ) : (
            <SentencePanel sentence={panel.sentence} onClose={() => closeFloat(panel.id)} embedded />
          )}
        </PaperFloatCard>
      ))}

      {answerPop ? createPortal((
        <div
          className="paper-answer-pop"
          style={{
            position: "fixed",
            left: answerPop.x,
            top: answerPop.y,
            zIndex: 2100,
            width: 300,
            maxHeight: 260,
            overflow: "auto",
            background: "#fff",
            border: "1px solid #d1d5db",
            borderRadius: 8,
            boxShadow: "0 6px 24px rgba(0,0,0,0.16)",
            padding: 10,
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <strong>第 {answerPop.no} 题</strong>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              aria-label="关闭"
              onClick={() => setAnswerPop(null)}
              style={{ border: "none", background: "transparent", fontSize: 16, cursor: "pointer" }}
            >
              ×
            </button>
          </div>
          <div style={{ fontSize: 13, lineHeight: 1.7 }}>
            <div>答案：<b style={{ color: "#15803d" }}>{answers[answerPop.no]?.answer}</b></div>
            {answers[answerPop.no]?.analysis
              ? <div style={{ color: "#4b5563" }}>解析：{answers[answerPop.no].analysis}</div>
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

      
    </div>
  );
}