import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板「词库」页，对齐桌面 LibraryPane 的结构：
 * 词书网格（积累本 + 各词书卡片：科目/卡数/新卡/到期）
 * → 词书内部（返回 + 筛选 tag/category/keyword + 卡片行：收藏/改类/状态/删除）。
 * 数据与桌面同源（listDecks/listCards/listTags/getCategoryStats/deleteCard）。
 * 卡片模板抽屉、AI 补全、荧光标记词为桌面本地能力，移动端不做。
 */

const CATEGORY_LABEL = {
  new: '生词',
  writing: '写作词汇',
  phrase: '词组',
};

function stateLabel(state) {
  const value = Number(state) || 0;
  if (value === 0) return '新卡';
  if (value >= 4) return '已掌握';
  return '学习中';
}

export default function TabletLibrary() {
  const [decks, setDecks] = useState([]);
  const [starredTotal, setStarredTotal] = useState(0);
  const [categoryStats, setCategoryStats] = useState(null);
  const [tags, setTags] = useState([]);
  const [selectedDeck, setSelectedDeck] = useState('');
  const [filters, setFilters] = useState({ tag: '', category: '', keyword: '' });
  const [cards, setCards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busyId, setBusyId] = useState('');

  const isStarred = selectedDeck === '__starred';
  const currentDeck = decks.find((deck) => deck.id === selectedDeck) || null;

  useEffect(() => {
    Promise.all([
      api.decks(),
      api.categoryStats().catch(() => null),
      api.tags().catch(() => null),
      api.cards('', 0, '', '', { starred: true }).catch(() => null),
    ]).then(([decksData, statsData, tagsData, starredData]) => {
      setDecks(decksData?.decks || []);
      setCategoryStats(statsData || null);
      setTags(tagsData?.tags || []);
      setStarredTotal(Number(starredData?.total) || 0);
    }).catch((err) => setError(err?.message || '词库加载失败'));
  }, []);

  const load = useCallback(async () => {
    if (!selectedDeck) { setCards([]); return; }
    setLoading(true);
    setError('');
    try {
      const data = await api.cards(
        isStarred ? '' : selectedDeck,
        0,
        filters.keyword.trim(),
        filters.category,
        isStarred ? { starred: true } : (filters.tag ? { tag: filters.tag } : {}),
      );
      setCards(data?.items || []);
    } catch (err) {
      setError(err?.message || '卡片加载失败');
    } finally {
      setLoading(false);
    }
  }, [selectedDeck, filters, isStarred]);

  useEffect(() => { load(); }, [load]);

  const openDeck = (id) => {
    setSelectedDeck(id);
    setFilters({ tag: '', category: '', keyword: '' });
    setMessage('');
  };

  const toggleStar = async (card) => {
    if (busyId) return;
    setBusyId(card.id);
    setMessage('');
    try {
      await api.starCard(card.id, !card.starred);
      if (isStarred) await load();
      else setCards((prev) => prev.map((item) => (item.id === card.id ? { ...item, starred: !card.starred } : item)));
    } catch (err) {
      setMessage(err?.message || '收藏操作失败');
    } finally {
      setBusyId('');
    }
  };

  const changeCategory = async (cardId, category) => {
    if (busyId) return;
    setBusyId(cardId);
    setMessage('');
    try {
      await api.updateCard(cardId, { category });
      setCards((prev) => prev.map((item) => (item.id === cardId ? { ...item, category } : item)));
      setMessage(`已改为${CATEGORY_LABEL[category] || category}`);
    } catch (err) {
      setMessage(err?.message || '改类失败');
    } finally {
      setBusyId('');
    }
  };

  const removeCard = async (card) => {
    if (busyId) return;
    setBusyId(card.id);
    setMessage('');
    try {
      await api.removeCard(card.id);
      await load();
      setMessage(`已删除「${card.focusEn}」及其例句`);
    } catch (err) {
      setMessage(err?.message || '删除失败');
    } finally {
      setBusyId('');
    }
  };

  // 词书网格：积累本 + 各词书
  if (!selectedDeck) {
    return (
      <div className="t-decks t-lib-page">
        <div className="t-decks-head">
          <span className="t-decks-title">词库</span>
          <span className="m-hint">按词书管理卡片：筛选、改类、收藏、删除</span>
        </div>
        {error ? <div className="m-error">{error}</div> : null}
        <div className="t-lib-grid">
          <button type="button" className="t-lib-card is-starred" onClick={() => openDeck('__starred')}>
            <span className="t-lib-cover is-starred">★</span>
            <span className="t-lib-info">
              <span className="t-lib-name">积累本</span>
              <span className="t-lib-sub">观看/词库中点亮星号的表达</span>
              <span className="t-lib-stats"><b>{starredTotal}</b> 条收藏</span>
            </span>
            <span className="t-lib-arrow">›</span>
          </button>
          {decks.map((deck) => (
            <button type="button" className="t-lib-card" key={deck.id} onClick={() => openDeck(deck.id)}>
              <span className="t-lib-cover">{(deck.subject || '英').slice(0, 1)}</span>
              <span className="t-lib-info">
                <span className="t-lib-name">{deck.name}</span>
                <span className="t-lib-sub">{deck.subject || '英语'} · {deck.cardCount} 张卡片</span>
                <span className="t-lib-stats">
                  <span><b>{deck.newCount || 0}</b> 新卡</span>
                  <span><b>{deck.dueCount || 0}</b> 到期</span>
                </span>
              </span>
              <span className="t-lib-arrow">›</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // 词书内部：筛选 + 卡片行
  return (
    <div className="t-decks t-lib-page">
      <div className="t-decks-head">
        <button type="button" className="m-extra-btn" onClick={() => { setSelectedDeck(''); setCards([]); }}>
          ‹ 返回词书
        </button>
        <span className="t-decks-title">{isStarred ? '★ 积累本' : currentDeck?.name || '词库'}</span>
        <span className="m-hint">
          {isStarred
            ? `已收藏 ${cards.length} 条 · 再点星号可移出`
            : `${currentDeck?.cardCount ?? 0} 张卡片 · 新卡 ${currentDeck?.newCount || 0} · 到期 ${currentDeck?.dueCount || 0}`}
        </span>
      </div>
      <div className="t-lib-filters">
        <select
          value={filters.category}
          onChange={(event) => setFilters((prev) => ({ ...prev, category: event.target.value }))}
          aria-label="分类筛选"
        >
          <option value="">全部分类</option>
          <option value="new">生词{categoryStats ? `（${categoryStats.new}）` : ''}</option>
          <option value="writing">写作词汇{categoryStats ? `（${categoryStats.writing}）` : ''}</option>
          <option value="phrase">词组{categoryStats ? `（${categoryStats.phrase}）` : ''}</option>
        </select>
        {!isStarred ? (
          <select
            value={filters.tag}
            onChange={(event) => setFilters((prev) => ({ ...prev, tag: event.target.value }))}
            aria-label="标签筛选"
          >
            <option value="">全部标签</option>
            {tags.map((item) => (
              <option key={item.tag} value={item.tag}>{item.tag}（{item.count}）</option>
            ))}
          </select>
        ) : null}
        <input
          value={filters.keyword}
          onChange={(event) => setFilters((prev) => ({ ...prev, keyword: event.target.value }))}
          placeholder="搜索中文或英文"
        />
      </div>
      {error ? <div className="m-error">{error}</div> : null}
      {message ? <div className="m-hint">{message}</div> : null}
      {loading ? <div className="m-hint">加载中…</div> : null}
      <div className="t-lib-list">
        {!loading && !cards.length ? (
          <div className="m-hint">
            {isStarred ? '积累本还是空的：在观看或词库里点卡片上的星号收藏。' : '这本词书还没有卡片。'}
          </div>
        ) : null}
        {cards.map((card) => (
          <div className="t-lib-row" key={card.id}>
            <div className="t-lib-row-main">
              <div className="t-lib-focus">{card.focusEn || '旧整句卡（未转换）'}</div>
              <div className="t-lib-hint">{card.hintZh || card.promptZh || '—'}</div>
            </div>
            <div className="t-lib-row-side">
              <button
                type="button"
                className={`t-lib-star${card.starred ? ' is-on' : ''}`}
                disabled={busyId === card.id}
                onClick={() => toggleStar(card)}
                title={card.starred ? '取消收藏（移出积累本）' : '加入积累本'}
              >
                {card.starred ? '★' : '☆'}
              </button>
              <select
                className="t-lib-cat"
                value={card.category || 'new'}
                disabled={busyId === card.id}
                onChange={(event) => changeCategory(card.id, event.target.value)}
                aria-label="修改分类"
              >
                <option value="new">生词</option>
                <option value="writing">写作词汇</option>
                <option value="phrase">词组</option>
              </select>
              {card.tag ? <span className="t-chip">{card.tag}</span> : null}
              <span className="t-lib-state">{stateLabel(card.state)}</span>
              <button
                type="button"
                className="m-extra-btn"
                disabled={busyId === card.id}
                onClick={() => removeCard(card)}
                title="删除该卡与例句"
              >
                删
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}