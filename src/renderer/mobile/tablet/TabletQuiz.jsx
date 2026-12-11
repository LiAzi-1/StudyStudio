import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板「小测」页，对齐桌面 QuizPane 的翻译小测与组题配置：
 * 组题配置（题量数字框 / 词库范围多选 / 分类多选 / 类型 radio / 开始按钮）
 * → 答题页（中文提示 → 输入英文 → 服务端判分 → 写 practice_records + FSRS，
 *   错卡自动进错词本）→ 结算页。
 * 数据与桌面同源（quiz_sessions / practice_records / translation_wrong_book）。
 */

export default function TabletQuiz() {
  const [phase, setPhase] = useState('setup'); // setup | quiz | done
  const [coverage, setCoverage] = useState(null);
  const [decks, setDecks] = useState([]);
  const [selectedDecks, setSelectedDecks] = useState([]); // 多选词库 id
  const [selectedCategories, setSelectedCategories] = useState([]); // 多选分类（不含 rare 全选时留空）
  const [kindFilter, setKindFilter] = useState(''); // '' | 'phrase' | 'word'
  const [count, setCount] = useState(20);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  const [session, setSession] = useState(null); // { sessionId, items, index }
  const [answer, setAnswer] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [stats, setStats] = useState({ correct: 0, wrong: 0, skipped: 0 });
  const startedAtRef = useRef(Date.now());
  const inputRef = useRef(null);

  useEffect(() => {
    api.quizCoverage().then((data) => setCoverage(data || null)).catch(() => {});
    api.decks().then((res) => setDecks(res?.decks || [])).catch(() => {});
    api.quizResume()
      .then((data) => {
        const resumed = data?.session;
        if (resumed && Array.isArray(resumed.items) && resumed.items.length) {
          setSession({
            sessionId: resumed.sessionId,
            items: resumed.items,
            index: Math.min(Number(resumed.index) || 0, resumed.items.length),
          });
          setPhase('quiz');
        }
      })
      .catch(() => {});
  }, []);

  const item = session?.items?.[session?.index ?? 0] || null;
  const isLast = session ? session.index >= session.items.length : false;
  const maxCount = Math.max(1, Number(coverage?.available) || 0);
  const categoryChips = [
    { id: 'all', label: '全部' },
    { id: 'new', label: coverage?.categoryStats?.find((entry) => entry.category === 'new')?.count ?? 0 },
    { id: 'rare', label: coverage?.categoryStats?.find((entry) => entry.category === 'rare')?.count ?? 0 },
    { id: 'writing', label: coverage?.categoryStats?.find((entry) => entry.category === 'writing')?.count ?? 0 },
    { id: 'phrase', label: coverage?.categoryStats?.find((entry) => entry.category === 'phrase')?.count ?? 0 },
  ].map((entry) => (entry.id === 'all'
    ? { id: 'all', label: '全部' }
    : { id: entry.id, label: `${entry.label}` }));

  const toggleDeck = (deckId) => {
    setSelectedDecks((prev) => (prev.includes(deckId)
      ? prev.filter((id) => id !== deckId)
      : [...prev, deckId]));
  };

  const toggleCategory = (id) => {
    if (id === 'all') { setSelectedCategories([]); return; }
    setSelectedCategories((prev) => (prev.includes(id)
      ? prev.filter((item) => item !== id)
      : [...prev.filter((item) => item !== 'all'), id]));
  };

  const start = async () => {
    setStarting(true);
    setError('');
    try {
      const scope = {};
      if (selectedDecks.length) scope.decks = selectedDecks;
      if (selectedCategories.length) scope.categories = selectedCategories;
      if (kindFilter) scope.kinds = [kindFilter];
      const data = await api.quizStart({ scope, count: Math.min(count, maxCount), typedOnly: false });
      setSession({ sessionId: data.sessionId, items: data.items || [], index: 0 });
      setStats({ correct: 0, wrong: 0, skipped: 0 });
      setPhase('quiz');
    } catch (err) {
      setError(err?.message || '组题失败');
    } finally {
      setStarting(false);
    }
  };

  // 切题重置本地作答状态
  useEffect(() => {
    if (phase !== 'quiz' || !session) return;
    setAnswer('');
    setResult(null);
    setError('');
    startedAtRef.current = Date.now();
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }, [session?.index, phase, session?.sessionId]);

  const submit = async () => {
    if (!item || !session || busy) return;
    if (!answer.trim()) { setError('请先写出英文表达'); return; }
    setBusy(true);
    setError('');
    try {
      const data = await api.quizAnswer({
        sessionId: session.sessionId,
        index: session.index,
        userAnswer: answer.trim(),
        hintLevel: 0,
        durationMs: Date.now() - startedAtRef.current,
      });
      const verdict = data?.grade?.verdict || 'wrong';
      setResult({
        verdict,
        score: data?.grade?.score,
        expected: data?.result?.expected || data?.expected || null,
      });
      setStats((prev) => ({ ...prev, [verdict === 'correct' ? 'correct' : 'wrong']: prev[verdict === 'correct' ? 'correct' : 'wrong'] + 1 }));
    } catch (err) {
      setError(err?.message || '提交失败');
    } finally {
      setBusy(false);
    }
  };

  const next = async (skip = false) => {
    if (!session || busy) return;
    if (skip && !result) {
      setBusy(true);
      try {
        await api.quizSkip({ sessionId: session.sessionId, index: session.index });
        setStats((prev) => ({ ...prev, skipped: prev.skipped + 1 }));
      } catch (err) {
        setError(err?.message || '跳过失败');
        return;
      } finally {
        setBusy(false);
      }
    } else if (!result && !skip) return;
    const nextIndex = session.index + 1;
    if (nextIndex >= session.items.length) {
      try { await api.quizFinish({ sessionId: session.sessionId }); } catch { /* 忽略 */ }
      setSession({ ...session, index: nextIndex });
      setPhase('done');
      return;
    }
    setSession({ ...session, index: nextIndex });
  };

  // 结算页
  if (phase === 'done') {
    const total = session?.items.length || 0;
    const accuracy = total ? Math.round((stats.correct / total) * 100) : 0;
    return (
      <div className="t-decks t-quiz-page">
        <div className="t-decks-head">
          <span className="t-decks-title">本轮小测完成</span>
        </div>
        <div className="t-quiz-summary">
          <div className="t-quiz-score">
            <b>{stats.correct}</b>
            <span>/{total}</span>
          </div>
          <div className="t-quiz-meta">
            <span>正确率 {accuracy}%</span>
            <span>答错 {stats.wrong}</span>
            <span>跳过 {stats.skipped}</span>
          </div>
          <div className="m-hint">答错的卡片会自动进入错词本。</div>
          <div className="t-import-actions">
            <button type="button" className="m-btn primary" onClick={() => setPhase('setup')}>再来一轮</button>
          </div>
        </div>
      </div>
    );
  }

  // 组题配置页
  if (phase === 'setup') {
    return (
      <div className="t-decks t-quiz-page">
        <div className="t-decks-head">
          <span className="t-decks-title">翻译小测</span>
          <span className="m-hint">中文提示 → 拼出英文表达（判分入库，错卡进错词本）</span>
        </div>
        <div className="t-quiz-setup">
          <div className="t-quiz-form">
            <div className="t-quiz-form-row">
              <span className="t-quiz-form-label">本轮配置</span>
              <span className="m-hint">默认从所有已学中抽取；当前筛选范围可抽 {coverage?.total ?? '…'} 张</span>
            </div>
            <div className="t-quiz-form-row">
              <span className="t-quiz-form-label">题量</span>
              <input
                type="number"
                min="1"
                max={maxCount}
                value={count}
                onChange={(event) => setCount(Math.max(1, Math.min(Number(event.target.value) || 1, maxCount)))}
                aria-label="题量"
              />
              <span className="m-hint">最多 {maxCount} 题</span>
            </div>
          </div>
          <div className="t-quiz-form">
            <div className="t-quiz-form-label">词库范围（可多选，不选即全部）</div>
            <div className="t-quiz-chips">
              {decks.map((deck) => (
                <button
                  key={deck.id}
                  type="button"
                  className={`t-quiz-chip${selectedDecks.includes(deck.id) ? ' is-on' : ''}`}
                  onClick={() => toggleDeck(deck.id)}
                >
                  {deck.name}
                </button>
              ))}
            </div>
          </div>
          <div className="t-quiz-form">
            <div className="t-quiz-form-label">分类（默认全部，可选一个或多个）</div>
            <div className="t-quiz-chips">
              {categoryChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  className={`t-quiz-chip${(chip.id === 'all' && !selectedCategories.length) || selectedCategories.includes(chip.id) ? ' is-on' : ''}`}
                  onClick={() => toggleCategory(chip.id)}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
          <div className="t-quiz-form">
            <div className="t-quiz-form-label">类型</div>
            <div className="t-quiz-chips">
              {[{ id: '', label: '不限' }, { id: 'phrase', label: '仅词组' }, { id: 'word', label: '仅单词' }].map((option) => (
                <button
                  key={option.id || 'any'}
                  type="button"
                  className={`t-quiz-chip is-radio${kindFilter === option.id ? ' is-on' : ''}`}
                  onClick={() => setKindFilter(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          {error ? <div className="m-error">{error}</div> : null}
          <div className="t-import-actions">
            <button type="button" className="m-btn primary" disabled={starting} onClick={start}>
              {starting ? '组题中…' : `开始小测（${Math.min(count, maxCount)} 题）`}
            </button>
            <span className="m-hint">答错的卡片会自动进入错词本</span>
          </div>
        </div>
      </div>
    );
  }

  // 答题页
  const promptZh = item?.promptZh || '—';
  const exampleText = item?.exampleText || '';
  const blanks = Array.isArray(item?.blanks) ? item.blanks : [];
  const slotCount = blanks.length || (item?.blanked ? 1 : 0);
  const expected = result?.expected
    || (exampleText && blanks.length === 1 ? exampleText.slice(blanks[0].start, blanks[0].end) : '');
  const multiExpected = blanks.length > 1 && exampleText
    ? blanks.map((blank) => exampleText.slice(blank.start, blank.end)).join(' ')
    : expected;

  return (
    <div className="t-decks t-quiz-page">
      <div className="t-decks-head">
        <span className="t-decks-title">第 {(session?.index ?? 0) + 1} / {session?.items.length} 题</span>
        <span className="m-hint">对 {stats.correct} · 错 {stats.wrong}</span>
      </div>
      {error ? <div className="m-error">{error}</div> : null}
      {isLast && !item ? null : (
        <div className="t-quiz-card">
          <div className="t-quiz-prompt">{promptZh}</div>
          {exampleText && item.blanked ? (
            <div className="t-quiz-example">
              {exampleText.slice(0, blanks[0]?.start ?? item.blankStart)}
              <span className="t-quiz-blank">
                {'_'.repeat(Math.max(2, (blanks[0]?.end ?? item.blankEnd) - (blanks[0]?.start ?? item.blankStart)))}
              </span>
              {exampleText.slice(blanks[0]?.end ?? item.blankEnd)}
            </div>
          ) : null}
          {slotCount > 1 ? <div className="m-hint">本题含 {slotCount} 个空</div> : null}
          <textarea
            ref={inputRef}
            className="t-import-textarea t-quiz-input"
            rows={2}
            value={answer}
            disabled={Boolean(result) || busy}
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                if (result) next();
                else submit();
              }
            }}
            placeholder="写下英文表达"
          />
          {result ? (
            <div className={`t-quiz-result is-${result.verdict}`}>
              <b>{result.verdict === 'correct' ? '答对了' : '再试试'}</b>
              {multiExpected ? <span>答案：{multiExpected}</span> : null}
              {result.verdict === 'wrong' ? <span>再答一次或下一题继续</span> : null}
            </div>
          ) : null}
          <div className="t-import-actions">
            {result ? (
              <button type="button" className="m-btn primary" disabled={busy} onClick={() => next()}>
                下一题
              </button>
            ) : (
              <>
                <button type="button" className="m-btn primary" disabled={busy} onClick={submit}>
                  {busy ? '判分中…' : '提交（Enter）'}
                </button>
                <button type="button" className="m-btn" disabled={busy} onClick={() => next(true)}>跳过</button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}