import React, { useEffect, useMemo, useRef, useState } from 'react';
import { playKey, playError, playLevelUp, primeAudio } from '../../lib/typingFx.js';

/**
 * 移动端写作正文：与桌面 WritingEssay 同构（阅读 / 跟打 / 逐句练习、三档难度、
 * 挖空、词汇标记、进度与完成卡片）。差异只在输入方式——桌面监听物理键盘，
 * 移动端额外提供一个隐形输入框唤起虚拟键盘，判定逻辑与桌面完全一致。
 */

function soundEnabled() {
  try { return window.localStorage.getItem('openexam:view:sound') !== '0'; } catch { return true; }
}
function fxEnabled() {
  try { return window.localStorage.getItem('openexam:view:fx') !== '0'; } catch { return true; }
}
function savePreference(key, value) {
  try { window.localStorage.setItem(key, value ? '1' : '0'); } catch { /* 忽略 */ }
}

const LEVELS = [
  { id: 'advanced', label: '高级' },
  { id: 'standard', label: '稳妥' },
  { id: 'basic', label: '小白' },
];

export const THEME_COLORS = {
  social_change: '#4f7cff',
  importance: '#3fae6b',
  dual: '#d99a3d',
};

export const MARK_CATEGORY_META = {
  new: { label: '生词', hint: '第一次见或还没记牢的词' },
  rare: { label: '熟词僻义', hint: '认识，但这里取的是另一个意思' },
  writing: { label: '写作词汇', hint: '可以迁移到作文的表达' },
};

function escapeReg(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function markRanges(text, marks) {
  const source = String(text || '');
  const list = [...(marks || [])]
    .filter((item) => item && String(item.focusEn || '').trim())
    .sort((a, b) => String(b.focusEn).length - String(a.focusEn).length);
  const ranges = [];
  for (const mark of list) {
    const word = String(mark.focusEn).trim();
    const head = /^[A-Za-z]/.test(word) ? '(?<![A-Za-z])' : '';
    const tail = /[A-Za-z]$/.test(word) ? '(?![A-Za-z])' : '';
    const re = new RegExp(`${head}${escapeReg(word)}${tail}`, 'gi');
    let match = re.exec(source);
    while (match) {
      const start = match.index;
      const end = start + match[0].length;
      if (!ranges.some((item) => start < item.end && end > item.start)) ranges.push({ start, end, mark });
      if (match[0].length === 0) re.lastIndex += 1;
      match = re.exec(source);
    }
  }
  return ranges.sort((a, b) => a.start - b.start);
}

function highlightText(text, marks, activeMarkId, onMarkClick) {
  const ranges = markRanges(text, marks);
  if (!ranges.length) return text;
  const nodes = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) nodes.push(text.slice(cursor, range.start));
    const { mark } = range;
    nodes.push(
      <mark
        key={`hl_${index}_${range.start}`}
        className={`wp-mark is-${mark.category || 'writing'} ${mark.cardId ? 'is-linked' : ''} ${activeMarkId === mark.id ? 'is-active' : ''}`}
        title={`${MARK_CATEGORY_META[mark.category]?.label || '写作词汇'}${mark.hintZh ? ` · ${mark.hintZh}` : ''}`}
        onClick={(event) => { event.stopPropagation(); onMarkClick?.(mark); }}
      >
        {text.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  });
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function segClass(block) {
  return `wp-seg-${block}`;
}

function renderRich(text, marks, renderSlot, activeMarkId, onMarkClick) {
  const parts = String(text || '').split(/(【[^】]+】)/g);
  return parts.map((part, index) => {
    if (/^【[^】]+】$/.test(part)) {
      return renderSlot(part.slice(1, -1), index);
    }
    return <React.Fragment key={`txt_${index}`}>{highlightText(part, marks, activeMarkId, onMarkClick)}</React.Fragment>;
  });
}

function tipText(sentence) {
  const tips = (sentence.tips || []).join(' · ');
  const slots = sentence.slotsUsed?.length ? `替换位：${sentence.slotsUsed.join(' / ')}` : '';
  return [tips, slots].filter(Boolean).join(' ｜ ');
}

function TipsLine({ sentence }) {
  const text = tipText(sentence);
  if (!text) return null;
  return <p className="wp-tip-line"><span className="wp-tip-label">点拨</span>{text}</p>;
}

function ReadingLine({ sentence, level, marks, activeMarkId, onMarkClick, openSlots, onToggleSlot, onSelect, showZh, showTips }) {
  const grabSelection = (event) => {
    const sel = window.getSelection?.();
    const text = String(sel?.toString?.() || '').trim();
    if (!text || text.length > 80 || /\n/.test(text)) return;
    if (sel?.anchorNode && !event.currentTarget.contains(sel.anchorNode)) return;
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    const rect = range?.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return;
    onSelect(text, sentence, {
      x: Math.min(window.innerWidth - 160, Math.max(160, rect.left + rect.width / 2)),
      y: rect.bottom + 44 > window.innerHeight ? Math.max(52, rect.top - 10) : rect.bottom + 10,
      above: rect.bottom + 44 > window.innerHeight,
    });
  };

  const renderSlot = (key, index) => {
    const id = `${sentence.id}:${key}`;
    const isOpen = openSlots.some((item) => item.id === id);
    return (
      <button
        key={`gap_${index}`}
        type="button"
        className={`wp-gap ${isOpen ? 'is-open' : ''}`}
        aria-expanded={isOpen}
        title="点击查看 / 收起本主题的替换内容"
        onClick={() => onToggleSlot(sentence, key)}
      >
        {key}
      </button>
    );
  };

  return (
    <div className="wp-sent">
      <div className="wp-sent-gutter">
        <span className="wp-sent-no">{String(sentence.seq || 0).padStart(2, '0')}</span>
        <span className="wp-sent-tag">{sentence.functionTag}</span>
      </div>
      <div className="wp-sent-main">
        <p
          className="wp-en"
          onMouseUp={grabSelection}
          onTouchEnd={(event) => { const target = event.currentTarget; window.setTimeout(() => grabSelection({ currentTarget: target }), 60); }}
        >
          {renderRich(sentence[level], marks, renderSlot, activeMarkId, onMarkClick)}
        </p>
        {showZh && sentence.zh ? <p className="wp-zh">{sentence.zh}</p> : null}
        {showTips ? <TipsLine sentence={sentence} /> : null}
      </div>
    </div>
  );
}

function buildTokens(text) {
  const parts = String(text || '').split(/(【[^】]+】)/g);
  const tokens = [];
  for (const part of parts) {
    if (/^【[^】]+】$/.test(part)) {
      tokens.push({ type: 'slot', value: part.slice(1, -1) });
      continue;
    }
    for (const ch of part) {
      if (/[A-Za-z]/.test(ch)) tokens.push({ type: 'letter', value: ch });
      else tokens.push({ type: 'static', value: ch });
    }
  }
  return tokens;
}

function PracticeLine({ sentence, level, active, done, round, onComplete, onToggleSlot, showZh, showTips, showHint = false, reveal, soundOn = true, fxOn = true }) {
  const tokens = useMemo(() => buildTokens(sentence[level]), [sentence, level]);
  const letters = useMemo(() => tokens.filter((item) => item.type === 'letter'), [tokens]);
  const [status, setStatus] = useState(() => Array(letters.length).fill('hidden'));
  const [freshIndex, setFreshIndex] = useState(-1);
  const [greenPop, setGreenPop] = useState(false);
  const cursorRef = useRef(0);
  const finishedRef = useRef(false);
  const inputRef = useRef(null);

  useEffect(() => {
    setStatus(Array(letters.length).fill('hidden'));
    cursorRef.current = 0;
    finishedRef.current = false;
    setFreshIndex(-1);
    setGreenPop(false);
  }, [letters.length, sentence.id, level, round]);

  // 纯挖空句（如「金句」）没有字母可打，进入该句即自动完成，避免练习卡住
  useEffect(() => {
    if (!active) return;
    if (letters.length === 0 && !finishedRef.current) {
      finishedRef.current = true;
      onComplete?.();
    }
  }, [active, letters.length]);

  useEffect(() => {
    if (active && !done) inputRef.current?.focus();
  }, [active, done, sentence.id, round]);

  const flash = (index) => {
    if (!fxOn) return;
    setFreshIndex(index);
    window.setTimeout(() => setFreshIndex((current) => (current === index ? -1 : current)), 320);
  };

  const backspace = () => {
    const index = cursorRef.current;
    if (status[index] !== 'revealed') return;
    setStatus((prev) => {
      const next = prev.slice();
      next[index] = 'hidden';
      return next;
    });
    if (soundOn) playError();
  };

  const typeLetter = (letterKey) => {
    if (!active || done || !/^[A-Za-z]$/.test(letterKey || '')) return;
    const index = cursorRef.current;
    if (index >= letters.length) return;
    const expected = letters[index].value;
    const ok = letterKey.toLowerCase() === expected.toLowerCase();

    if (!ok) {
      // 打错：揭示该位正确字母并报错音，进度停在本位，打到正确字母才继续
      setStatus((prev) => {
        const next = prev.slice();
        next[index] = 'revealed';
        return next;
      });
      if (soundOn) playError();
      flash(index);
      return;
    }

    setStatus((prev) => {
      const next = prev.slice();
      next[index] = 'typed';
      return next;
    });
    if (soundOn) playKey();
    flash(index);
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

  const handlerRef = useRef(null);
  handlerRef.current = (event) => {
    if (!active || done) return;
    const tag = String(event.target?.tagName || '');
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || event.target?.isContentEditable) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Backspace') { event.preventDefault(); backspace(); return; }
    const rawKey = event.key;
    const letterKey = /^[A-Za-z]$/.test(rawKey)
      ? rawKey
      : (/^Key[A-Z]$/.test(event.code || '') ? event.code.slice(3) : '');
    if (!letterKey) return;
    event.preventDefault();
    typeLetter(letterKey);
  };
  useEffect(() => {
    if (!active || done) return undefined;
    const handler = (event) => handlerRef.current(event);
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [active, done]);

  let letterIndex = 0;
  const nodes = tokens.map((token, index) => {
    if (token.type === 'slot') {
      return (
        <button
          key={index}
          type="button"
          className="wp-gap"
          onClick={(event) => { event.stopPropagation(); onToggleSlot?.(sentence, token.value); }}
        >
          {token.value}
        </button>
      );
    }
    if (token.type === 'static') return <span key={index}>{token.value}</span>;
    const state = status[letterIndex];
    const slotIndex = letterIndex;
    const key = `l_${index}`;
    letterIndex += 1;
    if (state === 'typed') return <span key={key} className={`wp-letter typed${slotIndex === freshIndex ? ' is-fresh' : ''}`}>{token.value}</span>;
    if (state === 'revealed') return <span key={key} className="wp-letter revealed">{token.value}</span>;
    if (reveal) return <span key={key} className="wp-letter pending">{token.value}</span>;
    return <span key={key} className="wp-letter hidden">·</span>;
  });

  return (
    <div
      id={`wp-practice-${sentence.id}`}
      className={`wp-sent wp-practice-sent ${active ? 'is-active' : ''} ${done ? 'is-done' : ''} ${greenPop ? 'is-green-pop' : ''}`}
      onClick={() => { if (active && !done) inputRef.current?.focus(); }}
    >
      <div className="wp-sent-gutter">
        <span className={`wp-sent-state ${done ? 'is-done' : active ? 'is-active' : ''}`}>
          {done ? '✓' : String(sentence.seq || 0).padStart(2, '0')}
        </span>
        <span className="wp-sent-tag">{sentence.functionTag}</span>
      </div>
      <div className="wp-sent-main">
        <p className="wp-en wp-practice-en">{nodes}</p>
        {active && !done ? (
          <>
            <p className="wp-typing-hint">直接敲英文即可；打错会标红，退格可清除标红字母</p>
            <input
              ref={inputRef}
              className="wp-touch-input"
              type="text"
              defaultValue=""
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              aria-label="逐句输入"
              placeholder="点这里唤起键盘输入"
              onChange={(event) => {
                const value = event.target.value || '';
                for (const ch of value) { if (/^[A-Za-z]$/.test(ch)) typeLetter(ch); }
                event.target.value = '';
              }}
              onKeyDown={(event) => {
                if (event.key === 'Backspace') { event.preventDefault(); backspace(); }
              }}
            />
          </>
        ) : null}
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
  readMode, setReadMode, openSlots, onToggleSlot,
}) {
  const [doneCount, setDoneCount] = useState(0);
  const [round, setRound] = useState(0);
  const [pending, setPending] = useState(null);
  const [showZh, setShowZh] = useState(true);
  const [showTips, setShowTips] = useState(true);
  const [follow, setFollow] = useState(false);
  const [practiceMode, setPracticeMode] = useState('hard');
  const [soundOn, setSoundOn] = useState(soundEnabled);
  const [fxOn, setFxOn] = useState(fxEnabled);
  const completionRef = useRef(null);

  const essayMarks = useMemo(
    () => (marks || []).filter((item) => !item.essayRef || item.essayRef === template.title),
    [marks, template.title],
  );
  const themeColor = template.themeColor || THEME_COLORS[template.id] || '#5b8cff';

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
      if (!event.target.closest?.('.wp-selbar')) setPending(null);
    };
    const dismissOnMove = () => setPending(null);
    const onKeyDown = (event) => { if (event.key === 'Escape') setPending(null); };
    document.addEventListener('mousedown', dismiss);
    document.addEventListener('scroll', dismissOnMove, true);
    window.addEventListener('resize', dismissOnMove);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', dismiss);
      document.removeEventListener('scroll', dismissOnMove, true);
      window.removeEventListener('resize', dismissOnMove);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pending]);

  const toggleSound = () => {
    setSoundOn((current) => {
      const next = !current;
      savePreference('openexam:view:sound', next);
      if (next) primeAudio();
      return next;
    });
  };
  const toggleFx = () => {
    setFxOn((current) => {
      const next = !current;
      savePreference('openexam:view:fx', next);
      return next;
    });
  };

  const total = template.sentences.length;
  const practiceActive = readMode === 'practice' || follow;

  useEffect(() => {
    if (!practiceActive) return undefined;
    const sentence = template.sentences[Math.min(doneCount, Math.max(0, total - 1))];
    const frame = window.requestAnimationFrame(() => {
      const target = doneCount >= total
        ? completionRef.current
        : document.getElementById(`wp-practice-${sentence?.id}`);
      if (!target) return;
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [doneCount, practiceActive, template.id, template.sentences, total, round]);

  return (
    <div className="wp-essay-wrap" style={{ '--wp-theme': themeColor }}>
      <div className="wp-essay-head">
        <div className="wp-essay-head-main">
          <div className="wp-essay-title">
            <h3>{template.title}</h3>
            <span className="wp-essay-sub">{template.subtitle} · {template.examLevel} · 共 {total} 句</span>
          </div>
          <div className="wp-pill-group" aria-label="写作学习模式">
            <button
              type="button"
              aria-pressed={readMode === 'read' && !follow}
              className={`wp-pill ${readMode === 'read' && !follow ? 'is-active' : ''}`}
              onClick={() => { setReadMode('read'); setFollow(false); }}
            >
              阅读
            </button>
            <button
              type="button"
              aria-pressed={readMode === 'read' && follow}
              className={`wp-pill ${readMode === 'read' && follow ? 'is-active' : ''}`}
              onClick={() => { primeAudio(); setReadMode('read'); setFollow(true); }}
            >
              跟打
            </button>
            <button
              type="button"
              aria-pressed={readMode === 'practice'}
              className={`wp-pill ${readMode === 'practice' ? 'is-active' : ''}`}
              onClick={() => { primeAudio(); setFollow(false); setReadMode('practice'); }}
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
              className={`wp-level ${level === item.id ? 'is-active' : ''}`}
              onClick={() => setLevel(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        {readMode === 'practice' ? (
          <div className="wp-pill-group wp-practice-levels" aria-label="练习难度">
            <button type="button" aria-pressed={practiceMode === 'easy'} className={`wp-pill ${practiceMode === 'easy' ? 'is-active' : ''}`} onClick={() => setPracticeMode('easy')}>简单</button>
            <button type="button" aria-pressed={practiceMode === 'hard'} className={`wp-pill ${practiceMode === 'hard' ? 'is-active' : ''}`} onClick={() => setPracticeMode('hard')}>困难</button>
          </div>
        ) : null}
        <div className="wp-toggles">
          <span className="wp-tools-label">显示</span>
          <button type="button" aria-pressed={showZh} className={`wp-toggle ${showZh ? 'is-on' : ''}`} onClick={() => setShowZh((value) => !value)}>中文</button>
          <button type="button" aria-pressed={showTips} className={`wp-toggle ${showTips ? 'is-on' : ''}`} onClick={() => setShowTips((value) => !value)}>点拨</button>
          {readMode === 'practice' || follow ? (
            <>
              <span className="wp-tools-divider" />
              <button type="button" aria-pressed={soundOn} className={`wp-toggle ${soundOn ? 'is-on' : ''}`} onClick={toggleSound}>音效</button>
              <button type="button" aria-pressed={fxOn} className={`wp-toggle ${fxOn ? 'is-on' : ''}`} onClick={toggleFx}>动效</button>
            </>
          ) : null}
        </div>
      </div>

      {pending ? (
        <div
          className={`wp-selbar ${pending.above ? 'is-above' : ''}`}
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
            <strong>{follow ? '跟打进度' : '练习进度'}</strong>
            <span aria-live="polite">{doneCount} / {total} 句</span>
          </div>
          <div
            className="wp-progress"
            role="progressbar"
            aria-label={follow ? '跟打进度' : '练习进度'}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={doneCount}
          >
            <i style={{ width: `${(doneCount / Math.max(1, total)) * 100}%` }} />
          </div>
          <div className="wp-practice-actions">
            <button type="button" className="wp-btn ghost" disabled={doneCount === 0} onClick={() => setDoneCount((value) => Math.max(0, value - 1))}>上一句</button>
            <button type="button" className="wp-btn ghost" onClick={() => setDoneCount((value) => Math.min(total, value + 1))}>跳过本句</button>
            <button type="button" className="wp-btn" onClick={() => { setDoneCount(0); setRound((value) => value + 1); }}>重新开始</button>
          </div>
        </div>
      ) : null}

      <div className="wp-essay-main">
        <div className={`wp-essay ${readMode === 'practice' ? 'wp-practice' : ''}`}>
          {template.blocks.map((block) => {
            const sentences = template.sentences.filter((sentence) => sentence.block === block.seg);
            return (
              <section id={`wp-block-${template.id}-${block.seg}`} key={block.seg} className={`wp-para ${segClass(block.seg)}`}>
                <div className="wp-para-head">
                  <span className="wp-para-role">{block.role}</span>
                  <span className="wp-para-intent">{block.intent}</span>
                  <span className="wp-para-count">{sentences.length} 句</span>
                </div>
                <div className="wp-para-sents">
                  {sentences.map((sentence) => {
                    const index = template.sentences.findIndex((item) => item.id === sentence.id);
                    const practiceView = readMode === 'practice' || (readMode === 'read' && follow);
                    return practiceView ? (
                      <PracticeLine
                        key={sentence.id}
                        sentence={sentence}
                        level={level}
                        round={round}
                        active={index === doneCount}
                        done={index < doneCount}
                        reveal={readMode === 'read'}
                        onToggleSlot={onToggleSlot}
                        onComplete={() => setDoneCount((value) => Math.max(value, index + 1))}
                        showZh={showZh}
                        showTips={showTips}
                        showHint={practiceMode === 'easy'}
                        soundOn={soundOn}
                        fxOn={fxOn}
                      />
                    ) : (
                      <ReadingLine
                        key={sentence.id}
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
                      />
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
            <strong>{follow ? '整篇跟打结束' : '整篇练习结束'}</strong>
            <p>已完成 {total} 句。可以巩固一遍，也可以回到阅读查看挖空与词汇标记。</p>
          </div>
          <div className="wp-complete-actions">
            <button type="button" className="wp-btn ghost" onClick={() => { setDoneCount(0); setRound((value) => value + 1); }}>再练一轮</button>
            <button type="button" className="wp-btn solid" onClick={() => { setFollow(false); setReadMode('read'); }}>返回阅读</button>
          </div>
        </div>
      ) : null}

      {!practiceActive ? (
        <p className="wp-hint">点击句中挖空查看本主题替换内容；选中英文词或词组可加入写作词汇。</p>
      ) : null}
    </div>
  );
}
