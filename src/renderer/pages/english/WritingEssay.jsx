import React, { useEffect, useMemo, useRef, useState } from "react";
import { playKey, playError, playLevelUp, primeAudio } from "../../lib/typingFx.js";
import { speakText } from "../../lib/speech.js";
import { findNeedleRanges, renderRanges } from "../../lib/rangeHighlight.js";
import { fillSlots } from "./writingContent.js";
import { slotStyle } from "./writingSlots.js";
import Icon from "../../components/ui/Icon.jsx";

function soundEnabled() {
  try { return window.localStorage.getItem("openexam:view:sound") !== "0"; } catch { return true; }
}
function fxEnabled() {
  try { return window.localStorage.getItem("openexam:view:fx") !== "0"; } catch { return true; }
}
function savePreference(key, value) {
  try { window.localStorage.setItem(key, value ? "1" : "0"); } catch { /* 忽略 */ }
}

const LEVELS = [
  { id: "advanced", label: "高级" },
  { id: "standard", label: "稳妥" },
  { id: "basic", label: "小白" },
];

export const THEME_COLORS = {
  social_change: "#4f7cff",
  importance: "#3fae6b",
  dual: "#d99a3d",
};

export const MARK_CATEGORY_META = {
  new: { label: "生词", hint: "第一次见或还没记牢的词" },
  rare: { label: "熟词僻义", hint: "认识，但这里取的是另一个意思" },
  writing: { label: "写作词汇", hint: "可以迁移到作文的表达" },
};

function highlightText(text, marks, activeMarkId, onMarkClick) {
  const list = [...(marks || [])]
    .filter((item) => item && String(item.focusEn || "").trim())
    .sort((a, b) => String(b.focusEn).length - String(a.focusEn).length);
  const ranges = [];
  for (const mark of list) {
    for (const range of findNeedleRanges(text, mark.focusEn, { wordBoundary: true })) {
      if (!ranges.some((item) => range.start < item.end && range.end > item.start)) ranges.push({ ...range, mark });
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  if (!ranges.length) return text;
  return renderRanges(text, ranges, (chunk, range, index) => (
    <mark
      key={`hl_${index}_${range.start}`}
      className={`wp-mark is-${range.mark.category || "writing"} ${range.mark.cardId ? "is-linked" : ""} ${activeMarkId === range.mark.id ? "is-active" : ""}`}
      title={`${MARK_CATEGORY_META[range.mark.category]?.label || "写作词汇"}${range.mark.hintZh ? ` · ${range.mark.hintZh}` : ""}`}
      onClick={(event) => { event.stopPropagation(); onMarkClick?.(range.mark, event); }}
    >
      {chunk}
    </mark>
  ));
}

function segClass(block) {
  return `wp-seg-${block}`;
}

function renderRich(text, marks, renderSlot, activeMarkId, onMarkClick) {
  const parts = String(text || "").split(/(【[^】]+】)/g);
  return parts.map((part, index) => {
    if (/^【[^】]+】$/.test(part)) {
      return renderSlot(part.slice(1, -1), index);
    }
    return <React.Fragment key={`txt_${index}`}>{highlightText(part, marks, activeMarkId, onMarkClick)}</React.Fragment>;
  });
}

function tipText(sentence) {
  const tips = (sentence.tips || []).join(" · ");
  const slots = sentence.slotsUsed?.length ? `替换位：${sentence.slotsUsed.join(" / ")}` : "";
  return [tips, slots].filter(Boolean).join(" ｜ ");
}

function TipsLine({ sentence }) {
  const text = tipText(sentence);
  if (!text) return null;
  return <p className="wp-tip-line"><span className="wp-tip-label">点拨</span>{text}</p>;
}

/** 把含【替换位】的句子按当前 mapping 填成通顺英文，用于朗读 */
function spokenSentence(text, mapping) {
  const filled = fillSlots(text || "", mapping || {});
  // 极端情况下仍有没填上的【占位】：去掉括号只读其中的词，避免把括号读出来
  return String(filled)
    .replace(/【([^】]+)】/g, (_, key) => key)
    .replace(/\s+/g, " ")
    .trim();
}

/** 句子里还有没填上的挖空（替换位）：与正文里 wp-gap 的填充判定保持一致 */
function hasUnfilledSlot(text, mapping, pickedKeys) {
  const keys = String(text || "").match(/【([^】]+)】/g) || [];
  return keys.some((item) => {
    const key = item.slice(1, -1);
    return !(mapping?.[key] && pickedKeys?.has?.(key));
  });
}

/** 每句末尾的朗读按钮：读填好主题词后的通顺整句；挖空没填上时不出现 */
function SentenceSound({ sentence, level, mapping, pickedKeys }) {
  const speak = (event) => {
    event.stopPropagation();
    const text = spokenSentence(sentence?.[level], mapping);
    if (text) speakText(text);
  };
  // 挖空词还没填上：读出来会混着占位词、意思不通，先不显示喇叭
  if (hasUnfilledSlot(sentence?.[level], mapping, pickedKeys)) return null;
  return (
    <button
      type="button"
      className="wp-sound"
      onClick={speak}
      onMouseDown={(event) => event.stopPropagation()}
      aria-label="朗读这句话"
      title="朗读这句话（含已选主题词）"
    >
      <Icon name="volume" size={15} />
    </button>
  );
}

function ReadingLine({ sentence, level, marks, activeMarkId, onMarkClick, openSlots, onToggleSlot, onSelect, showZh, showTips, mapping, pickedKeys, slotColors }) {
  const onMouseUp = (event) => {
    const sel = window.getSelection?.();
    const text = String(sel?.toString?.() || "").trim();
    if (!text || text.length > 80 || /\n/.test(text)) return;
    if (sel?.anchorNode && !event.currentTarget.contains(sel.anchorNode)) return;
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    const rect = range?.getBoundingClientRect();
    if (!rect) return;
    onSelect(text, sentence, {
      x: Math.min(window.innerWidth - 160, Math.max(160, rect.left + rect.width / 2)),
      y: rect.bottom + 44 > window.innerHeight ? Math.max(52, rect.top - 10) : rect.bottom + 10,
      above: rect.bottom + 44 > window.innerHeight,
    });
  };

  const renderSlot = (key, index) => {
    const id = `${sentence.id}:${key}`;
    const isOpen = openSlots.some((item) => item.id === id);
    const picked = pickedKeys?.has?.(key) && mapping?.[key];
    const value = picked ? String(mapping[key]) : key;
    // 长替换内容（如整句金句）在正文里按普通文字排版换行，避免被截断
    const isLong = picked && value.length > 24;
    return (
      <button
        key={`gap_${index}`}
        type="button"
        style={slotStyle(slotColors?.[key])}
        className={`wp-gap ${isOpen ? "is-open" : ""} ${picked ? "is-picked" : ""} ${isLong ? "is-long" : ""}`}
        aria-expanded={isOpen}
        title={`【${key}】点击在右侧查看 / 编辑本主题词`}
        onClick={() => onToggleSlot(sentence, key)}
      >
        {picked ? highlightText(value, marks, activeMarkId, onMarkClick) : value}
      </button>
    );
  };

  return (
    <div className="wp-sent">
      <div className="wp-sent-gutter">
        <span className="wp-sent-no">{String(sentence.seq || 0).padStart(2, "0")}</span>
        <span className="wp-sent-tag">{sentence.functionTag}</span>
      </div>
      <div className="wp-sent-main">
        <SentenceSound sentence={sentence} level={level} mapping={mapping} pickedKeys={pickedKeys} />
        <p className="wp-en" onMouseUp={onMouseUp}>{renderRich(sentence[level], marks, renderSlot, activeMarkId, onMarkClick)}</p>
        {showZh && sentence.zh ? <p className="wp-zh">{sentence.zh}</p> : null}
        {showTips ? <TipsLine sentence={sentence} /> : null}
      </div>
    </div>
  );
}

function PracticeLine({ sentence, level, active, done, round, onComplete, onBack, onToggleSlot, showZh, showTips, showHint = false, reveal, soundOn = true, fxOn = true, mapping, pickedKeys, slotColors }) {
  // 把被点选的主题替换位展开成可拼写的字母，并标记 picked 以便高亮
  const tokens = useMemo(() => {
    const parts = String(sentence[level] || "").split(/(【[^】]+】)/g);
    const list = [];
    for (const part of parts) {
      const slot = /^【([^】]+)】$/.exec(part);
      if (slot) {
        const key = slot[1];
        const picked = Boolean(pickedKeys?.has?.(key) && mapping?.[key]);
        if (picked) {
          // 已填入主题词：直接展开成可拼写的单词，中文占位不再显示
          for (const ch of String(mapping[key])) {
            list.push({ type: /[A-Za-z]/.test(ch) ? "letter" : "static", value: ch, picked: true, slotKey: key });
          }
        } else {
          list.push({ type: "slot", value: key });
        }
        continue;
      }
      for (const ch of part) {
        list.push({ type: /[A-Za-z]/.test(ch) ? "letter" : "static", value: ch });
      }
    }
    return list;
  }, [sentence, level, mapping, pickedKeys]);
  const letters = useMemo(() => tokens.filter((item) => item.type === "letter"), [tokens]);
  const [status, setStatus] = useState(() => Array(letters.length).fill("hidden"));

  const [freshIndex, setFreshIndex] = useState(-1);
  const [greenPop, setGreenPop] = useState(false);
  const cursorRef = useRef(0);

  const finishedRef = useRef(false);

  useEffect(() => {
    setStatus(Array(letters.length).fill("hidden"));
    cursorRef.current = 0;
    finishedRef.current = false;

    setFreshIndex(-1);
    setGreenPop(false);
  }, [letters.length, sentence.id, level, round]);

  useEffect(() => {
    if (!active) return;
    if (finishedRef.current) {
      setStatus((prev) => {
        const next = prev.slice();
        if (next.length) next[next.length - 1] = "hidden";
        return next;
      });
      cursorRef.current = Math.max(0, letters.length - 1);
      finishedRef.current = false;
    }

  }, [active, letters.length]);

  // 纯挖空句（如「金句」）没有字母可打，进入该句即自动完成，避免练习卡住
  useEffect(() => {
    if (!active) return;
    if (letters.length === 0 && !finishedRef.current) {
      finishedRef.current = true;
      onComplete?.();
    }
  }, [active, letters.length]);

  const removeLast = () => {
    const index = cursorRef.current;
    if (index <= 0) return false;
    setStatus((prev) => {
      const next = prev.slice();
      next[index - 1] = "hidden";
      return next;
    });
    cursorRef.current = index - 1;
    finishedRef.current = false;
    return true;
  };

  const onKeyDown = (event) => {
    if (!active || done) return;
    const tag = String(event.target?.tagName || "");
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || event.target?.isContentEditable) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    // 空格/回车不参与拼写：直接吞掉，避免激活仍带焦点的「跳过本句」等按钮
    if (event.key === " " || event.code === "Space" || event.key === "Enter") {
      event.preventDefault();
      return;
    }

    if (event.key === "Backspace" || event.code === "Backspace") {
      event.preventDefault();
      // 只回退“打错”的那一位（该位已被揭示正确字母）；已打对的字母不回退
      const backIndex = cursorRef.current;
      if (status[backIndex] === "revealed") {
        setStatus((prev) => {
          const next = prev.slice();
          next[backIndex] = "hidden";
          return next;
        });
        if (soundOn) playError();
      }
      return;
    }
    // 不切输入法也能打：优先取 event.key；中文输入法组合态下取物理键 event.code
    const rawKey = event.key;
    const letterKey = /^[A-Za-z]$/.test(rawKey)
      ? rawKey
      : (/^Key[A-Z]$/.test(event.code || "") ? event.code.slice(3) : "");
    if (!letterKey) return;
    event.preventDefault();
    const index = cursorRef.current;
    if (index >= letters.length) return;
    const expected = letters[index].value;
    const ok = letterKey.toLowerCase() === expected.toLowerCase();

    if (!ok) {
      // 打错：揭示该位正确字母并报错音，但进度停在本位，必须打到正确字母才继续
      setStatus((prev) => {
        const next = prev.slice();
        next[index] = "revealed";
        return next;
      });
      if (soundOn) playError();
      if (fxOn) {
        setFreshIndex(index);
        window.setTimeout(() => setFreshIndex((current) => (current === index ? -1 : current)), 320);
      }
      return;
    }

    setStatus((prev) => {
      const next = prev.slice();
      next[index] = "typed";
      return next;
    });
    if (soundOn) playKey();
    if (fxOn) {
      setFreshIndex(index);
      window.setTimeout(() => setFreshIndex((current) => (current === index ? -1 : current)), 320);
    }
    cursorRef.current = index + 1;
    if (cursorRef.current >= letters.length && !finishedRef.current) {
      finishedRef.current = true;
      if (soundOn) playLevelUp();
      if (fxOn) {
        setGreenPop(true);
        window.setTimeout(() => setGreenPop(false), 520);
      }
      onComplete?.();
    }
  };

  const handlerRef = useRef(onKeyDown);
  handlerRef.current = onKeyDown;
  useEffect(() => {
    if (!active || done) return undefined;
    const handler = (event) => handlerRef.current(event);
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [active, done]);

  let letterIndex = 0;
  const renderLetter = (token, index) => {
    const state = status[letterIndex];
    const slotIndex = letterIndex;
    const key = `l_${index}`;
    letterIndex += 1;
    if (state === "typed") return <span key={key} className={`wp-letter typed${slotIndex === freshIndex ? " is-fresh" : ""}`}>{token.value}</span>;
    if (state === "revealed") return <span key={key} className="wp-letter revealed">{token.value}</span>;
    if (reveal) return <span key={key} className="wp-letter pending">{token.value}</span>;
    return <span key={key} className="wp-letter hidden">·</span>;
  };

  // 先按空白切成「单词」单元：整词不换行，换行只发生在词与词之间，避免拼写到一半跳到下一行
  const units = [];
  let wordBuffer = [];
  const flushWord = () => {
    if (!wordBuffer.length) return;
    // 一个「词」里如果所有字母都来自同一个已点选的主题词，就把整词（含紧跟的标点）算作该主题词
    const keys = new Set(wordBuffer
      .filter((item) => item.token.type === "letter")
      .map((item) => item.token.slotKey)
      .filter(Boolean));
    const slotKey = keys.size === 1 ? [...keys][0] : null;
    units.push({ kind: "word", items: wordBuffer, slotKey });
    wordBuffer = [];
  };
  tokens.forEach((token, index) => {
    if (token.type === "slot") {
      flushWord();
      units.push({ kind: "slot", token, index });
      return;
    }
    if (token.type === "static" && /^\s+$/.test(token.value)) {
      flushWord();
      units.push({ kind: "space", token, index });
      return;
    }
    wordBuffer.push({ token, index });
  });
  flushWord();

  // 相邻、同属一个主题词的词合并成一段高光：中间的空格也一起高亮，避免「一个词一个框」
  const blocks = [];
  let run = null;
  units.forEach((unit, index) => {
    if (unit.kind === "word" && unit.slotKey) {
      if (run && run.slotKey === unit.slotKey) run.units.push(unit);
      else {
        run = { kind: "run", slotKey: unit.slotKey, units: [unit] };
        blocks.push(run);
      }
      return;
    }
    if (unit.kind === "space") {
      const next = units[index + 1];
      if (run && next && next.kind === "word" && next.slotKey === run.slotKey) {
        run.units.push(unit);
        return;
      }
    }
    run = null;
    blocks.push({ kind: "unit", unit });
  });

  const renderWord = (unit) => (
    <span key={`w_${unit.items[0].index}`} className="wp-word">
      {unit.items.map((item) => (item.token.type === "letter"
        ? renderLetter(item.token, item.index)
        : <span key={`s_${item.index}`}>{item.token.value}</span>))}
    </span>
  );

  const nodes = blocks.map((block) => {
    if (block.kind === "run") {
      return (
        <span
          key={`run_${block.units[0].items[0].index}`}
          className="wp-pick"
          style={slotStyle(slotColors?.[block.slotKey])}
        >
          {block.units.map((unit) => (unit.kind === "space"
            ? <React.Fragment key={`sp_${unit.index}`}>{unit.token.value}</React.Fragment>
            : renderWord(unit)))}
        </span>
      );
    }
    const unit = block.unit;
    if (unit.kind === "space") return <React.Fragment key={`sp_${unit.index}`}>{unit.token.value}</React.Fragment>;
    if (unit.kind === "slot") {
      return (
        <button
          key={`gap_${unit.index}`}
          type="button"
          style={slotStyle(slotColors?.[unit.token.value])}
          className="wp-gap"
          onClick={(event) => { event.stopPropagation(); onToggleSlot?.(sentence, unit.token.value); }}
        >
          {unit.token.value}
        </button>
      );
    }
    // 整词包成不可断行的块；换行只发生在词间
    return renderWord(unit);
  });

  return (
    <div
      id={`wp-practice-${sentence.id}`}
      className={`wp-sent wp-practice-sent ${active ? "is-active" : ""} ${done ? "is-done" : ""} ${greenPop ? "is-green-pop" : ""}`}

    >
      <div className="wp-sent-gutter">
        <span className={`wp-sent-state ${done ? "is-done" : active ? "is-active" : ""}`}>
          {done ? "✓" : String(sentence.seq || 0).padStart(2, "0")}
        </span>
        <span className="wp-sent-tag">{sentence.functionTag}</span>
      </div>
      <div className="wp-sent-main">
        <SentenceSound sentence={sentence} level={level} mapping={mapping} pickedKeys={pickedKeys} />
        <p className="wp-en wp-practice-en">{nodes}</p>
        {active && !done ? <p className="wp-typing-hint">练习区不用输入框，直接敲英文即可；打错会标红</p> : null}
        {done || reveal || showHint ? (
          <>
            {showZh && sentence.zh ? <p className="wp-zh">{sentence.zh}</p> : null}
            {showTips ? <TipsLine sentence={sentence} /> : null}
          </>
        ) : null}

        </div>
    </div>
  );
}

export default function WritingEssay({
  template, level, setLevel, marks, onRequestMark, onOpenMark, activeMarkId,
  readMode, setReadMode, openSlots, onToggleSlot, mapping, pickedKeys, slotColors = {},
  showReciteMarks = false, onToggleRecite = null,
}) {
  const [doneCount, setDoneCount] = useState(0);
  const [round, setRound] = useState(0);
  const [pending, setPending] = useState(null);
  const [showZh, setShowZh] = useState(true);
  const [showTips, setShowTips] = useState(true);
  const [follow, setFollow] = useState(false);
  const [practiceMode, setPracticeMode] = useState("hard");
  const [soundOn, setSoundOn] = useState(soundEnabled);
  const [fxOn, setFxOn] = useState(fxEnabled);
  const completionRef = useRef(null);

  const essayMarks = useMemo(
    () => (marks || []).filter((item) => !item.essayRef || item.essayRef === template.title),
    [marks, template.title],
  );

  // 句子按段落分组 + 练习索引：避免渲染时反复 filter / findIndex 造成 O(n²)
  const sentenceByBlock = useMemo(() => {
    const map = new Map();
    for (const sentence of template.sentences) {
      const arr = map.get(sentence.block);
      if (arr) arr.push(sentence); else map.set(sentence.block, [sentence]);
    }
    return map;
  }, [template.sentences]);
  // 资料页：只有「有背诵价值」的句子进入练习（右键取消圆点的句子不参与）
  const practiceList = useMemo(
    () => (showReciteMarks ? template.sentences.filter((item) => item.recitable !== false) : template.sentences),
    [showReciteMarks, template.sentences],
  );
  const practiceIndexById = useMemo(() => {
    const map = new Map();
    practiceList.forEach((item, index) => map.set(item.id, index));
    return map;
  }, [practiceList]);
  const themeColor = template.themeColor || THEME_COLORS[template.id] || "#5b8cff";

  useEffect(() => {
    setDoneCount(0);
    setRound((value) => value + 1);
    setPending(null);
  }, [template.id, level, readMode]);

  useEffect(() => {
    setDoneCount(0);
    setRound((value) => value + 1);
  }, [follow]);

  useEffect(() => {
    if (!pending) return undefined;
    const dismiss = (event) => {
      if (!event.target.closest?.(".wp-selbar")) setPending(null);
    };
    const dismissOnMove = () => setPending(null);
    const onKeyDown = (event) => { if (event.key === "Escape") setPending(null); };
    document.addEventListener("mousedown", dismiss);
    document.addEventListener("scroll", dismissOnMove, true);
    window.addEventListener("resize", dismissOnMove);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", dismiss);
      document.removeEventListener("scroll", dismissOnMove, true);
      window.removeEventListener("resize", dismissOnMove);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pending]);

  const toggleSound = () => {
    setSoundOn((current) => {
      const next = !current;
      savePreference("openexam:view:sound", next);
      if (next) primeAudio();
      return next;
    });
  };
  const toggleFx = () => {
    setFxOn((current) => {
      const next = !current;
      savePreference("openexam:view:fx", next);
      return next;
    });
  };

  const total = practiceList.length;
  const practiceActive = readMode === "practice" || follow;

  useEffect(() => {
    if (!practiceActive) return undefined;
    const sentence = practiceList[Math.min(doneCount, Math.max(0, total - 1))];
    const frame = window.requestAnimationFrame(() => {
      const target = doneCount >= total
        ? completionRef.current
        : document.getElementById(`wp-practice-${sentence?.id}`);
      if (!target) return;
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [doneCount, practiceActive, template.id, practiceList, total, round]);

  return (
    <div className="wp-essay-wrap" style={{ "--wp-theme": themeColor }}>
      <div className="wp-essay-head">
        <div className="wp-essay-head-main">
          <div className="wp-essay-title">
            <h3>{template.title}</h3>
            <span className="wp-essay-sub">{template.subtitle} · {template.examLevel} · 共 {total} 句</span>
          </div>
          <div className="wp-pill-group" aria-label="写作学习模式">
            <button
              type="button"
              aria-pressed={readMode === "read" && !follow}
              className={`wp-pill ${readMode === "read" && !follow ? "is-active" : ""}`}
              onClick={() => { setReadMode("read"); setFollow(false); }}
            >
              阅读
            </button>
            <button
              type="button"
              aria-pressed={readMode === "read" && follow}
              className={`wp-pill ${readMode === "read" && follow ? "is-active" : ""}`}
              onClick={() => { primeAudio(); setReadMode("read"); setFollow(true); }}
            >
              跟打
            </button>
            <button
              type="button"
              aria-pressed={readMode === "practice"}
              className={`wp-pill ${readMode === "practice" ? "is-active" : ""}`}
              onClick={() => {
                primeAudio();
                setFollow(false);
                setReadMode("practice");

              }}
            >
              逐句练习
            </button>
          </div>
        </div>
      </div>
      <div className="wp-essay-tools">
        <div className="wp-levels">
          <span className="wp-tools-label">难度</span>
          {LEVELS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={level === item.id}
              className={`wp-level ${level === item.id ? "is-active" : ""}`}
              onClick={() => setLevel(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        {readMode === "practice" ? (
          <div className="wp-pill-group wp-practice-levels" aria-label="练习难度">
            <button
              type="button"
              aria-pressed={practiceMode === "easy"}
              className={`wp-pill ${practiceMode === "easy" ? "is-active" : ""}`}
              onClick={() => setPracticeMode("easy")}
            >
              简单
            </button>
            <button
              type="button"
              aria-pressed={practiceMode === "hard"}
              className={`wp-pill ${practiceMode === "hard" ? "is-active" : ""}`}
              onClick={() => setPracticeMode("hard")}
            >
              困难
            </button>
          </div>
        ) : null}
        <div className="wp-toggles">
          <span className="wp-tools-label">显示</span>
          <button type="button" aria-pressed={showZh} className={`wp-toggle ${showZh ? "is-on" : ""}`} onClick={() => setShowZh((value) => !value)}>中文</button>
          <button type="button" aria-pressed={showTips} className={`wp-toggle ${showTips ? "is-on" : ""}`} onClick={() => setShowTips((value) => !value)}>点拨</button>
          {readMode === "practice" || follow ? (
            <>
              <span className="wp-tools-divider" />
              <button type="button" aria-pressed={soundOn} className={`wp-toggle ${soundOn ? "is-on" : ""}`} onClick={toggleSound}>音效</button>
              <button type="button" aria-pressed={fxOn} className={`wp-toggle ${fxOn ? "is-on" : ""}`} onClick={toggleFx}>动效</button>
            </>
          ) : null}
        </div>
      </div>

      {pending ? (
        <div
          className={`wp-selbar ${pending.above ? "is-above" : ""}`}
          style={{ left: pending.x, top: pending.y }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {Object.entries(MARK_CATEGORY_META).map(([key, meta]) => (
            <button
              key={key}
              type="button"
              className={`wp-mark-btn is-${key}`}
              title={meta.hint}
              onClick={() => { onRequestMark?.(pending.text, pending.sentence, key); setPending(null); }}
            >
              {meta.label}
            </button>
          ))}
        </div>
      ) : null}

      {practiceActive && doneCount < total ? (
        <div className="wp-practice-foot">
          <div className="wp-practice-status">
            <strong>{follow ? "跟打进度" : "练习进度"}</strong>
            <span aria-live="polite">{doneCount} / {total} 句</span>
          </div>
          <div
            className="wp-progress"
            role="progressbar"
            aria-label={follow ? "跟打进度" : "练习进度"}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={doneCount}
          >
            <i style={{ width: `${(doneCount / Math.max(1, total)) * 100}%` }} />
          </div>
          <div className="wp-practice-actions">
            <button type="button" className="wp-btn ghost" disabled={doneCount === 0} onClick={(event) => { setDoneCount((value) => Math.max(0, value - 1)); event.currentTarget.blur(); }}>上一句</button>
            <button type="button" className="wp-btn ghost" onClick={(event) => { setDoneCount((value) => Math.min(total, value + 1)); event.currentTarget.blur(); }}>跳过本句</button>
            <button type="button" className="wp-btn" onClick={(event) => { setDoneCount(0); setRound((value) => value + 1); event.currentTarget.blur(); }}>重新开始</button>
          </div>
        </div>
      ) : null}

      <div className="wp-essay-main">
        <div className={`wp-essay ${readMode === "practice" ? "wp-practice" : ""}`}>
          {template.blocks.map((block) => {
            if (block.kind === "prose") {
              return (
                <section key={block.seg} id={`wp-block-${template.id}-${block.seg}`} className="wp-para wp-prose-block">
                  {block.intent ? <div className="wp-prose-head">{block.intent}</div> : null}
                  <p className="wp-prose">{block.text}</p>
                </section>
              );
            }
            const blockAll = sentenceByBlock.get(block.seg) || [];
            // 练习视图：只保留参与练习（有背诵价值）的句子；全被剔除的段落不渲染
            const sentences = practiceActive
              ? blockAll.filter((sentence) => practiceIndexById.has(sentence.id))
              : blockAll;
            if (practiceActive && !sentences.length) return null;
            return (
              <section id={`wp-block-${template.id}-${block.seg}`} key={block.seg} className={`wp-para ${segClass(block.seg)}${block.quality === "low" ? " is-low-quality" : block.quality === "high" ? " is-high-quality" : ""}`}>
                <div className="wp-para-head">
                  <span className="wp-para-role">{block.role}</span>
                  <span className="wp-para-intent">{block.intent}</span>
                  <span className="wp-para-count">{sentences.length} 句</span>
                </div>
                <div className="wp-para-sents">
                  {sentences.map((sentence) => {
                    const pIdx = practiceIndexById.get(sentence.id) ?? 0;
                    // 性能：练习态只为「当前句附近」挂重交互的 PracticeLine，其余按静态阅读渲染，长资料切模式不再卡
                    const practiceLive = practiceActive && pIdx >= doneCount - 1 && pIdx <= doneCount + 1;
                    let inner = practiceLive ? (
                      <PracticeLine
                        sentence={sentence}
                        level={level}
                        round={round}
                        active={pIdx === doneCount}
                        done={pIdx < doneCount}
                        reveal={readMode === "read"}
                        onToggleSlot={onToggleSlot}
                        onComplete={() => setDoneCount((value) => Math.max(value, pIdx + 1))}
                        onBack={() => setDoneCount((value) => Math.max(0, value - 1))}
                        showZh={showZh}
                        showTips={showTips}
                        showHint={practiceMode === "easy"}
                        soundOn={soundOn}
                        fxOn={fxOn}
                        mapping={mapping}
                        pickedKeys={pickedKeys}
                        slotColors={slotColors}
                      />
                    ) : (
                      <ReadingLine
                        sentence={sentence}
                        level={level}
                        marks={essayMarks}
                        activeMarkId={activeMarkId}
                        onMarkClick={onOpenMark}
                        openSlots={openSlots}
                        onToggleSlot={onToggleSlot}
                        onSelect={(text, target, position) => setPending({ text, sentence: target, ...position })}
                        showZh={showZh}
                        showTips={showTips}
                        mapping={mapping}
                        pickedKeys={pickedKeys}
                        slotColors={slotColors}
                      />
                    );
                    if (sentence.quality) {
                      inner = (
                        <div className={`wp-quality is-${sentence.quality}`}>
                          <span className="wp-quality-badge">{sentence.quality === "low" ? "⚠ 低端写法 · 不背" : "★ 高级示范"}</span>
                          {inner}
                        </div>
                      );
                    }
                    if (!showReciteMarks) {
                      return <React.Fragment key={sentence.id}>{inner}</React.Fragment>;
                    }
                    return (
                      <div
                        key={sentence.id}
                        className="wp-recite-cell"
                        title="右键切换该句是否参与背诵 / 练习"
                        onContextMenu={(event) => { event.preventDefault(); onToggleRecite?.(sentence.id); }}
                      >
                        {inner}
                        {sentence.recitable !== false ? <span className="wp-recite-dot" aria-hidden="true" /> : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>

      {practiceActive && doneCount >= total ? (
        <div ref={completionRef} className="wp-complete" role="status">
          <div>
            <span className="wp-complete-kicker">本轮完成</span>
            <strong>{follow ? "整篇跟打结束" : "整篇练习结束"}</strong>
            <p>已完成 {total} 句。可以巩固一遍，也可以回到阅读查看挖空与词汇标记。</p>
          </div>
          <div className="wp-complete-actions">
            <button type="button" className="wp-btn ghost" onClick={() => { setDoneCount(0); setRound((value) => value + 1); }}>再练一轮</button>
            <button type="button" className="wp-btn solid" onClick={() => { setFollow(false); setReadMode("read"); }}>返回阅读</button>
          </div>
        </div>
      ) : null}

      {!practiceActive ? (
        <p className="wp-hint">点击句中挖空，在最右侧查看本主题内容；选中英文词或词组可加入写作词汇。</p>
      ) : null}
    </div>
  );
}