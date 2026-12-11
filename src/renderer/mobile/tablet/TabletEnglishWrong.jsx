import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板英语「错词本」页，对齐桌面 WrongPane 的结构与数据：
 * getWrongBook() 错卡（判分未过自动进入，答对自动移出），按词库分组，
 * 卡片行显示词条/释义/标签/累计错次。
 * 「开始错词小测」跳转到小测 tab 由上层 onQuiz 处理。
 */

export default function TabletEnglishWrong({ decks: decksProp = [], onQuiz }) {
  const [items, setItems] = useState([]);
  const [decks, setDecks] = useState(decksProp);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedDeck, setSelectedDeck] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([
      api.englishWrongCards(),
      api.decks().catch(() => null),
    ])
      .then(([wrongRes, decksRes]) => {
        if (!alive) return;
        setItems(wrongRes?.items || []);
        if (decksRes?.decks) setDecks(decksRes.decks);
      })
      .catch((err) => { if (alive) setError(err?.message || '错词本加载失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const totalWrong = useMemo(
    () => items.reduce((sum, card) => sum + (Number(card.wrongCount) || 0), 0),
    [items],
  );

  const resetWrongCount = async (card) => {
    if (!api.englishWrongReset) return;
    const ok = window.confirm?.(`把「${card.focusEn || '该词'}」的累计错误次数清零？该词仍保留在错词本。`) ?? false;
    if (!ok) return;
    setError('');
    try {
      const result = await api.englishWrongReset(card.id);
      if (result && result.ok === false) throw new Error(result.message || '重置失败');
      const next = await api.englishWrongCards();
      setItems(next?.items || []);
    } catch (err) {
      setError(err?.message || '重置失败');
    }
  };

  const deckGroups = useMemo(() => {
    const byDeck = new Map();
    for (const card of items) {
      const key = card.deckId || '';
      if (!byDeck.has(key)) byDeck.set(key, []);
      byDeck.get(key).push(card);
    }
    return [...byDeck.entries()]
      .map(([deckId, cards]) => {
        const deck = decks.find((item) => item.id === deckId);
        const wrongTotal = cards.reduce((sum, card) => sum + (Number(card.wrongCount) || 0), 0);
        return { deckId, name: deck?.name || '未分组', cards, wrongTotal };
      })
      .filter((group) => group.cards.length > 0);
  }, [items, decks]);

  const isAll = selectedDeck === '__all';
  const visibleItems = isAll ? items : items.filter((card) => (card.deckId || '') === selectedDeck);
  const visibleWrong = visibleItems.reduce((sum, card) => sum + (Number(card.wrongCount) || 0), 0);

  // 分组网格：全部错词 + 各词库
  if (!selectedDeck) {
    return (
      <div className="t-decks t-ew-page">
        <div className="t-decks-head">
          <span className="t-decks-title">错词本</span>
          <span className="m-hint">判分未过的卡片自动进入，答对后自动移出</span>
        </div>
        {error ? <div className="m-error">{error}</div> : null}
        {loading ? <div className="m-hint">加载中…</div> : null}
        {!loading && !items.length ? (
          <div className="m-hint">错词本还是空的：小测或跟打判分未过的卡片会自动进入这里。</div>
        ) : null}
        <div className="t-lib-grid">
          {items.length ? (
            <button type="button" className="t-lib-card" onClick={() => setSelectedDeck('__all')}>
              <span className="t-lib-cover">✕</span>
              <span className="t-lib-info">
                <span className="t-lib-name">全部错词</span>
                <span className="t-lib-sub">跨词库复习所有未掌握的表达</span>
                <span className="t-lib-stats">
                  <span><b>{items.length}</b> 条错词</span>
                  <span><b>{totalWrong}</b> 次错误</span>
                </span>
              </span>
              <span className="t-lib-arrow">›</span>
            </button>
          ) : null}
          {deckGroups.map((group) => (
            <button type="button" className="t-lib-card" key={group.deckId || 'none'} onClick={() => setSelectedDeck(group.deckId)}>
              <span className="t-lib-cover">{(group.name || '英').slice(0, 1)}</span>
              <span className="t-lib-info">
                <span className="t-lib-name">{group.name}</span>
                <span className="t-lib-sub">错词分类</span>
                <span className="t-lib-stats">
                  <span><b>{group.cards.length}</b> 条错词</span>
                  <span><b>{group.wrongTotal}</b> 次错误</span>
                </span>
              </span>
              <span className="t-lib-arrow">›</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // 分组内部：错词列表 + 错词小测入口
  return (
    <div className="t-decks t-ew-page">
      <div className="t-decks-head">
        <button type="button" className="m-extra-btn" onClick={() => setSelectedDeck('')}>‹ 返回错词分类</button>
        <span className="t-decks-title">{isAll ? '全部错词' : (deckGroups.find((g) => g.deckId === selectedDeck)?.name || '错词')}</span>
        <span className="m-hint">{visibleItems.length} 条错词 · 累计错 {visibleWrong} 次</span>
        {onQuiz ? (
          <button
            type="button"
            className="m-btn primary"
            disabled={!visibleItems.length}
            onClick={() => onQuiz(visibleItems)}
          >
            开始错词小测（{visibleItems.length}）
          </button>
        ) : null}
      </div>
      <div className="t-lib-list">
        {visibleItems.map((card) => (
          <div className="t-ew-row" key={card.id}>
            <div className="t-lib-row-main">
              <div className="t-lib-focus">{card.focusEn || '—'}</div>
              <div className="t-lib-hint">{card.hintZh || '—'}</div>
            </div>
            {card.tag ? <span className="t-chip">{card.tag}</span> : null}
            <div className="t-ew-side">
              <div className="t-ew-count">错 {card.wrongCount} 次</div>
              <button
                type="button"
                className="t-ew-reset"
                disabled={!Number(card.wrongCount)}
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