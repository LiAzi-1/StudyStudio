import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import TypingInput from './TypingInput.jsx';
import {
  shadowTargetOf, sanitizeShadowText, splitShadowInput, shadowAllGreen, backspaceShadow,
} from './shadowTyping.mjs';

/** 判定结果文案（与桌面端 VERDICT_LABEL 同款） */
const VERDICT_LABEL = { correct: '正确', partial: '部分正确', wrong: '错误' };

/** 卡片中文提示：释义 → 触发提示 → 例句中文，取第一个非空 */
function hintOf(card) {
  return String(card?.hintZh || card?.promptZh || card?.definitionZh || '').trim();
}

/** 跟打次数：兼容 typingCount / typing_count */
function typingCountOf(card) {
  const value = Number(card?.typingCount ?? card?.typing_count ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** 逐词逐字符轨道：命中绿色、错误红色、当前词带光标 */
function ShadowTrack({ words, typed, wordIndex, done }) {
  return (
    <div className="t-sp-track" aria-hidden="true">
      {words.map((word, wi) => {
        const typedWord = String(typed[wi] || '');
        const isCurrent = wi === wordIndex && !done;
        const nodes = [];
        Array.from(word).forEach((ch, ci) => {
          if (isCurrent && ci === typedWord.length) {
            nodes.push(<span key={`caret-${ci}`} className="t-sp-caret" />);
          }
          if (ci < typedWord.length) {
            const ok = typedWord[ci].toLowerCase() === ch.toLowerCase();
            nodes.push(
              <span key={ci} className={`t-sp-char ${ok ? 'is-ok' : 'is-bad'}`}>{typedWord[ci]}</span>,
            );
          } else {
            nodes.push(<span key={ci} className="t-sp-char is-idle">{ch}</span>);
          }
        });
        if (isCurrent && typedWord.length >= word.length) {
          nodes.push(<span key="caret-end" className="t-sp-caret" />);
        }
        return <span key={wi} className="t-sp-word">{nodes}</span>;
      })}
    </div>
  );
}

/**
 * 移动端「学习」流程：跟打 → 可反复再来一遍巩固这 N 个 → 去小测 → 小测完成即本次学习结束。
 * 只有数量、没有批数/轮数；队列按跟打次数升序（薄弱词优先），过滤已掌握与衍生词。
 */
export default function MobileLearn() {
  // 初始默认值从 hub 设置面板写入的 localStorage 键读取
  const [decks, setDecks] = useState([]);
  const [deckId, setDeckId] = useState('');
  const [batchSize, setBatchSize] = useState(() => {
    try {
      const n = Math.floor(Number(localStorage.getItem('studystudio:mobile:learnBatch')));
      return Number.isFinite(n) && n > 0 ? String(n) : '10';
    } catch { return '10'; }
  });

  const [stage, setStage] = useState('setup'); // setup | shadow | shadowDone | quiz | result
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const [queue, setQueue] = useState([]);
  const [batch, setBatch] = useState([]);
  const [pass, setPass] = useState(1);

  // 跟打状态
  const [batchIndex, setBatchIndex] = useState(0);
  const [typed, setTyped] = useState([]);
  const [wordIndex, setWordIndex] = useState(0);
  const [done, setDone] = useState(false);

  // 小测状态
  const [quizIndex, setQuizIndex] = useState(0);
  const [quizAnswer, setQuizAnswer] = useState('');
  const [quizResult, setQuizResult] = useState(null);
  const [quizBusy, setQuizBusy] = useState(false);
  const [quizResults, setQuizResults] = useState([]);

  const usedRef = useRef(new Set());
  const sizeRef = useRef(10);
  const typedRef = useRef([]);
  const indexRef = useRef(0);
  const doneRef = useRef(false);
  const quizSubmitRef = useRef(false);
  const startRef = useRef(Date.now());
  const quizStartRef = useRef(Date.now());
  const completeTimerRef = useRef(null);

  // 当前卡的跟打目标词
  const currentCard = stage === 'shadow' ? (batch[batchIndex] || null) : null;
  const words = useMemo(() => shadowTargetOf(currentCard), [currentCard]);
  const wordsRef = useRef([]);
  useEffect(() => { wordsRef.current = words; }, [words]);

  useEffect(() => {
    let alive = true;
    api.decks()
      .then((res) => { if (alive) setDecks(res?.decks || []); })
      .catch((err) => { if (alive) setError(err?.message || '词库加载失败'); });
    return () => { alive = false; };
  }, []);

  useEffect(() => () => {
    if (completeTimerRef.current) clearTimeout(completeTimerRef.current);
  }, []);

  // 全绿完成当前卡：落库并自动进入本批下一张
  useEffect(() => {
    if (stage !== 'shadow' || doneRef.current) return undefined;
    const w = wordsRef.current;
    if (!w.length || !shadowAllGreen(w, typed)) return undefined;
    doneRef.current = true;
    setDone(true);
    const card = batch[batchIndex];
    if (card?.id) {
      const totalTokens = w.reduce((sum, word) => sum + word.length, 0);
      api.recordTyping({
        cardId: card.id,
        hitRatio: 1,
        targetTokens: totalTokens,
        correctTokens: totalTokens,
        durationMs: Math.max(0, Date.now() - startRef.current),
      }).catch(() => { /* 落库失败不打断跟打 */ });
    }
    const nextIndex = batchIndex + 1;
    const listLen = batch.length;
    if (completeTimerRef.current) clearTimeout(completeTimerRef.current);
    completeTimerRef.current = setTimeout(() => {
      completeTimerRef.current = null;
      if (nextIndex < listLen) {
        setBatchIndex(nextIndex);
        resetShadowState();
      } else {
        setStage('shadowDone');
      }
    }, 550);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, stage, batch, batchIndex]);

  function resetShadowState() {
    typedRef.current = [];
    indexRef.current = 0;
    doneRef.current = false;
    startRef.current = Date.now();
    setTyped([]);
    setWordIndex(0);
    setDone(false);
  }

  function beginShadowAt(index) {
    setBatchIndex(index);
    resetShadowState();
  }

  function applyChars(value) {
    const index = indexRef.current;
    const target = wordsRef.current[index] || '';
    if (!target) return;
    const nextValue = sanitizeShadowText(value, target);
    const previous = String(typedRef.current[index] || '');
    if (nextValue === previous) return;
    const next = typedRef.current.slice();
    next[index] = nextValue;
    typedRef.current = next;
    setTyped(next);
  }

  function handleInput(next) {
    if (doneRef.current) return;
    const { text, commit } = splitShadowInput(next);
    applyChars(text);
    if (commit) commitWord();
  }

  function commitWord() {
    if (doneRef.current) return;
    const index = indexRef.current;
    if (index >= wordsRef.current.length - 1) return;
    indexRef.current = index + 1;
    setWordIndex(index + 1);
  }

  function handleBackspace() {
    if (doneRef.current) return;
    const result = backspaceShadow(typedRef.current, indexRef.current);
    if (result.index === indexRef.current) return;
    typedRef.current = result.typed;
    indexRef.current = result.index;
    setTyped(result.typed);
    setWordIndex(result.index);
  }

  /** 从给定卡片里按顺序取未用过的前 count 个，并标记为已用 */
  function pickBatchFrom(cards, count) {
    const picked = [];
    for (const card of cards) {
      if (picked.length >= count) break;
      if (!card?.id || usedRef.current.has(card.id)) continue;
      usedRef.current.add(card.id);
      picked.push(card);
    }
    return picked;
  }

  /** 分页拉取词库全部卡片，累计上限 2000 */
  async function fetchAllDeckCards(id) {
    const all = [];
    const seen = new Set();
    let cursor = 0;
    for (let page = 0; page < 40; page += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api.cards(id, cursor, '', '');
      const items = Array.isArray(res?.items) ? res.items : [];
      for (const item of items) {
        if (item?.id && !seen.has(item.id)) { seen.add(item.id); all.push(item); }
      }
      const next = res?.nextCursor;
      if (next === null || next === undefined || next === '') break;
      if (all.length >= 2000) break;
      if (!items.length) break;
      cursor = next;
    }
    return all.slice(0, 2000);
  }

  async function startLearn() {
    if (loading) return;
    const size = clampInt(batchSize, 1, 50, 10);
    sizeRef.current = size;
    setError('');
    setMsg('');
    setLoading(true);
    try {
      const cards = await fetchAllDeckCards(deckId || '');
      const usable = cards
        .filter((card) => card.mastered !== true && card.isExtension !== true && shadowTargetOf(card).length > 0)
        .sort((a, b) => typingCountOf(a) - typingCountOf(b));
      if (!usable.length) {
        setError('该词库没有可学习的卡片（可能都已掌握或都是衍生词）');
        return;
      }
      usedRef.current = new Set();
      const firstBatch = pickBatchFrom(usable, size);
      setQueue(usable);
      setBatch(firstBatch);
      setPass(1);
      setQuizResults([]);
      setQuizIndex(0);
      setQuizAnswer('');
      setQuizResult(null);
      setStage('shadow');
      beginShadowAt(0);
    } catch (err) {
      setError(err?.message || '学习卡片加载失败');
    } finally {
      setLoading(false);
    }
  }

  /** 再来一遍：继续巩固当前这 N 个词（重置本遍进度，从头再跟打一遍，遍数+1） */
  function replayBatch() {
    if (!batch.length) return;
    setMsg('');
    setQuizResults([]);
    setQuizIndex(0);
    setQuizAnswer('');
    setQuizResult(null);
    setPass((value) => value + 1);
    setStage('shadow');
    beginShadowAt(0);
  }

  function goQuiz() {
    setError('');
    setMsg('');
    setQuizIndex(0);
    setQuizAnswer('');
    setQuizResult(null);
    setQuizResults([]);
    quizStartRef.current = Date.now();
    setStage('quiz');
  }

  async function submitQuiz() {
    // 物理键盘回车会同时命中窗口监听与输入框监听，用 ref 防重复提交
    if (quizSubmitRef.current) return;
    const card = batch[quizIndex];
    if (!card || quizBusy || quizResult) return;
    if (!quizAnswer.trim()) return;
    quizSubmitRef.current = true;
    setQuizBusy(true);
    setError('');
    try {
      const data = await api.submit({
        cardId: card.id,
        userAnswer: quizAnswer,
        durationMs: Math.max(0, Date.now() - quizStartRef.current),
      });
      setQuizResult(data || {});
      setQuizResults((prev) => [...prev, data || {}]);
    } catch (err) {
      setError(err?.message || '提交失败');
    } finally {
      quizSubmitRef.current = false;
      setQuizBusy(false);
    }
  }

  function nextQuiz() {
    setQuizResult(null);
    setQuizAnswer('');
    setError('');
    if (quizIndex + 1 < batch.length) {
      setQuizIndex(quizIndex + 1);
      quizStartRef.current = Date.now();
    } else {
      setStage('result');
    }
  }

  function resetToSetup() {
    setStage('setup');
    setError('');
    setMsg('');
    setBatch([]);
    setQueue([]);
    usedRef.current = new Set();
    setPass(1);
    setQuizResults([]);
    setQuizIndex(0);
    setQuizAnswer('');
    setQuizResult(null);
    resetShadowState();
  }

  const doneCount = stage === 'shadowDone'
    ? batch.length
    : (done ? Math.min(batchIndex + 1, batch.length) : batchIndex);
  const progressPct = batch.length ? Math.round((doneCount / batch.length) * 100) : 0;
  const firstCorrect = quizResults.filter((item) => item?.verdict === 'correct').length;
  const firstRate = batch.length ? Math.round((firstCorrect / batch.length) * 100) : 0;

  return (
    <div className="m-content ml-wrap">
      {error ? <div className="m-error">{error}</div> : null}

      {stage === 'setup' ? (
        <div className="m-card-detail ml-setup">
          <h2 className="ml-setup-title">学习设置</h2>
          <p className="m-hint">选择词库与学习数量，按跟打次数从薄弱词开始；跟打完这 N 个可反复再来一遍巩固，再去小测。</p>
          <label className="ml-field">
            <span className="ml-field-label">选择词库</span>
            <select
              className="ml-select"
              value={deckId}
              onChange={(event) => setDeckId(event.target.value)}
            >
              <option value="">全部词库</option>
              {decks.map((deck) => (
                <option key={deck.id} value={deck.id}>{deck.name}</option>
              ))}
            </select>
          </label>
          <label className="ml-field">
            <span className="ml-field-label">学习数量（1-50）</span>
            <input
              className="ml-num"
              type="number"
              min="1"
              max="50"
              value={batchSize}
              onChange={(event) => setBatchSize(event.target.value)}
            />
          </label>
          {msg ? <div className="m-hint">{msg}</div> : null}
          <button
            className="m-btn primary block"
            style={{ marginTop: 16 }}
            disabled={loading}
            onClick={startLearn}
          >
            {loading ? '加载词库…' : '开始学习'}
          </button>
        </div>
      ) : null}

      {stage === 'shadow' || stage === 'shadowDone' ? (
        <div className="ml-progress-head">
          <div className="ml-progress-title">学习 · 第 {pass} 遍</div>
          <div className="ml-progress-sub">本遍已跟打 {doneCount} / {batch.length}</div>
        </div>
      ) : null}

      {stage === 'shadow' || stage === 'shadowDone' ? (
        <div className="ml-bar"><i style={{ width: `${progressPct}%` }} /></div>
      ) : null}

      {stage === 'shadow' && currentCard ? (
        <div className="m-card-detail ml-card">
          <div className="m-section-label">看中文，敲英文</div>
          <div className="ml-hint-zh">{hintOf(currentCard) || '—'}</div>
          <div className="ml-word-box">
            <ShadowTrack words={words} typed={typed} wordIndex={wordIndex} done={done} />
            {!done && words.length ? (
              <TypingInput
                className="ml-type"
                autoFocus
                value={String(typed[wordIndex] || '')}
                onChange={handleInput}
                onSpace={commitWord}
                onBackspaceEmpty={handleBackspace}
                placeholder=""
              />
            ) : null}
          </div>
          <div className="m-hint">逐词跟打 · 空格切词 · 退格回退 · 请用英文输入法</div>
        </div>
      ) : null}

      {stage === 'shadowDone' ? (
        <div className="m-card-detail ml-card ml-done">
          <h3 className="ml-done-title">本遍跟打完成</h3>
          <p className="m-hint">共 {batch.length} 个词已跟打完。可再来一遍继续巩固这 {batch.length} 个，或直接去小测。</p>
          {msg ? <div className="m-hint">{msg}</div> : null}
          <div className="ml-done-actions">
            <button className="m-btn primary block" onClick={goQuiz}>去小测</button>
            <button className="m-btn block" onClick={replayBatch}>再来一遍（继续巩固这 {batch.length} 个）</button>
            <button className="m-btn block" onClick={resetToSetup}>返回学习设置</button>
          </div>
        </div>
      ) : null}

      {stage === 'quiz' && batch[quizIndex] ? (
        <div className="m-card-detail ml-card">
          <div className="m-section-label">小测 · 第 {quizIndex + 1} / {batch.length} 题</div>
          <div className="ml-hint-zh">{hintOf(batch[quizIndex]) || '—'}</div>
          <TypingInput
            className="m-input"
            autoFocus={!quizResult}
            disabled={Boolean(quizResult) || quizBusy}
            value={quizAnswer}
            onChange={setQuizAnswer}
            onEnter={quizResult ? nextQuiz : submitQuiz}
            allowSpace
            placeholder="输入英文"
          />
          {quizResult ? (
            <div className={`m-result ${quizResult.verdict || 'wrong'}`}>
              <b>{VERDICT_LABEL[quizResult.verdict] || '已提交'}</b>
              <div>参考答案：{quizResult.acceptedAnswer || '—'}</div>
            </div>
          ) : null}
          <div className="m-nav">
            {quizResult ? (
              <button className="m-btn primary" onClick={nextQuiz}>
                {quizIndex + 1 < batch.length ? '下一题' : '查看结算'}
              </button>
            ) : (
              <button
                className="m-btn primary"
                disabled={quizBusy || !quizAnswer.trim()}
                onClick={submitQuiz}
              >
                {quizBusy ? '提交中…' : '提交'}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {stage === 'result' ? (
        <div className="ml-result-page">
          <h2 className="ml-result-title">本次学习完成</h2>
          <div className="ml-result-stats">
            <div className="ml-stat"><b>{batch.length}</b><span>题量</span></div>
            <div className="ml-stat"><b>{firstCorrect}</b><span>首次答对</span></div>
            <div className="ml-stat"><b>{firstRate}%</b><span>首次答对率</span></div>
          </div>
          <div className="m-hint">这 {batch.length} 个词的小测已完成，本次学习结束。</div>
          {msg ? <div className="m-hint">{msg}</div> : null}
          <div className="ml-done-actions">
            <button className="m-btn block" onClick={resetToSetup}>返回学习设置</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
