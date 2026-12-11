import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import RichQuestionContent from '../../components/RichQuestionContent.jsx';

function trimText(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function plainText(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 平板错题三栏：左 分类+搜索+错题列表 / 中 题干详情 / 右 答案+复习操作。
 * 大屏一屏看题干、答案与操作，不用在列表与详情间来回跳。
 */
export default function TabletWrong({ onNavigate, onAskAi, refreshKey = 0 }) {
  const [items, setItems] = useState([]);
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');
  const [inputValue, setInputValue] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([
      api.wrong(query, category),
      api.wrongCategories().catch(() => null),
    ])
      .then(([data, cats]) => {
        if (!alive) return;
        const list = data?.items || [];
        setItems(list);
        if (cats) setCategories(cats.categories || []);
        setSelectedId((prev) => (list.some((item) => item.id === prev) ? prev : (list[0]?.id || '')));
      })
      .catch(() => { if (alive) setItems([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  function applyFilter(nextQuery, nextCategory) {
    setQuery(nextQuery);
    setCategory(nextCategory);
    setLoading(true);
    setNotice('');
    Promise.all([
      api.wrong(nextQuery, nextCategory),
      api.wrongCategories().catch(() => null),
    ])
      .then(([data, cats]) => {
        const list = data?.items || [];
        setItems(list);
        if (cats) setCategories(cats.categories || []);
        setSelectedId(list[0]?.id || '');
      })
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }

  const current = items.find((item) => item.id === selectedId) || null;

  async function handleJoinToday() {
    if (!current || busy) return;
    setBusy(true);
    try {
      await api.addWrongToday(current.id);
      setNotice('已加入今日复习');
    } catch (err) {
      setNotice(err.message || '加入失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  async function handleReview(outcome) {
    if (!current || busy) return;
    setBusy(true);
    try {
      await api.reviewWrong({ id: current.id, outcome });
      const rest = items.filter((item) => item.id !== current.id);
      setItems(rest);
      setSelectedId(rest[0]?.id || '');
      setNotice(outcome === 'remembered' ? '已标记为记住，移出错题本' : '已标记为忘记，稍后复习');
    } catch (err) {
      setNotice(err.message || '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  function askAi() {
    if (!current || !onAskAi) return;
    onAskAi([
      plainText(current.content),
      current.answer ? `答案：${plainText(current.answer)}` : '',
    ].filter(Boolean).join('\n\n'));
  }

  return (
    <div className="t-cols">
      {/* 左：分类 + 搜索 + 错题列表 */}
      <div className="t-col" style={{ flex: '0 0 280px' }}>
        <div className="t-col-head">
          <span className="l">错题本</span>
          <span className="r">{items.length} 题</span>
        </div>
        <div className="t-col-body">
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            <input
              value={inputValue}
              onChange={(event) => setInputValue(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') applyFilter(inputValue, category); }}
              placeholder="搜索题干 / 答案"
              style={{ flex: 1, minWidth: 0, padding: '7px 9px', borderRadius: 9, background: 'var(--m-card-2)', border: '1px solid var(--m-line-strong)', color: 'var(--m-text)', fontSize: 11.5 }}
            />
            <button className="t-btn ghost" style={{ padding: '7px 10px' }} onClick={() => applyFilter(inputValue, category)}>搜索</button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 10 }}>
            <span className={`t-chip${category ? '' : ' on'}`} style={{ cursor: 'pointer' }} onClick={() => applyFilter(inputValue, '')}>全部</span>
            {categories.map((cat) => (
              <span
                key={cat}
                className={`t-chip${category === cat ? ' on' : ''}`}
                style={{ cursor: 'pointer' }}
                onClick={() => applyFilter(inputValue, cat)}
              >
                {cat}
              </span>
            ))}
          </div>
          {loading && !items.length ? (
            <p style={{ color: 'var(--m-muted)', fontSize: 12 }}>加载中…</p>
          ) : null}
          {!loading && !items.length ? (
            <p style={{ color: 'var(--m-muted-2)', fontSize: 11.5 }}>错题本是空的，去桌面端练习后再来。</p>
          ) : null}
          <div className="t-tree">
            {items.map((item) => (
              <div
                key={item.id}
                className={`t-tree-item${selectedId === item.id ? ' active' : ''}`}
                style={{ paddingLeft: 8, alignItems: 'flex-start' }}
                onClick={() => { setSelectedId(item.id); setNotice(''); }}
              >
                <span className="dot" style={{ marginTop: 5 }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 12, lineHeight: 1.45 }}>
                    {trimText(plainText(item.content), 60) || '（无题干）'}
                  </span>
                  <span style={{ display: 'block', fontSize: 10, color: 'var(--m-muted-2)', marginTop: 2 }}>
                    {item.paperTitle || item.category || '错题'} · 阶段 {item.stage}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 中：题干详情 */}
      <div className="t-col" style={{ flex: 1.15 }}>
        <div className="t-col-head">
          <span className="l">{current ? `错题详情 · ${current.category || '未分类'}` : '错题详情'}</span>
          <span className="r">{current ? `阶段 ${current.stage}` : ''}</span>
        </div>
        <div className="t-col-body">
          {current ? (
            <>
              <RichQuestionContent value={current.content || '（无题干）'} className="m-rich-text" />
              {current.hasImages ? <p style={{ fontSize: 11, color: 'var(--m-amber)', marginTop: 8 }}>此题含图片，请在电脑端查看。</p> : null}
              <div className="t-divider" />
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="t-btn ghost" style={{ flex: 1 }} onClick={askAi}>问 AI 讲解</button>
                <button className="t-btn ghost" style={{ flex: 1 }} onClick={() => onNavigate && onNavigate('home')}>回到今日</button>
              </div>
            </>
          ) : (
            <p style={{ color: 'var(--m-muted)', fontSize: 12 }}>{loading ? '加载中…' : '从左侧选择一道错题'}</p>
          )}
        </div>
      </div>

      {/* 右：答案 + 复习操作 */}
      <div className="t-col transparent" style={{ flex: '0 0 280px', display: 'flex', flexDirection: 'column' }}>
        <div className="t-shadow-panel" style={{ gap: 10 }}>
          <div className="t-sp-title">答案与解析</div>
          <div className="t-sp-sub">{current?.paperTitle || current?.category || '错题'}</div>
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            {current?.answer ? (
              <RichQuestionContent value={current.answer} className="m-rich-text" />
            ) : (
              <p style={{ color: 'var(--m-muted-2)', fontSize: 11.5 }}>{current ? '该题暂无答案记录' : '选择错题后显示答案'}</p>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <span className="t-chip on">阶段 {current?.stage ?? '-'}</span>
            {current?.nextReviewAt ? <span className="t-chip">下次 {String(current.nextReviewAt).slice(0, 10)}</span> : null}
          </div>
          {notice ? <p style={{ fontSize: 11, color: 'var(--m-accent)', margin: 0 }}>{notice}</p> : null}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="t-btn ghost" style={{ flex: 1 }} disabled={busy || !current} onClick={handleJoinToday}>加入今日</button>
          <button className="t-btn ghost" style={{ flex: 1, color: 'var(--m-red)' }} disabled={busy || !current} onClick={() => handleReview('again')}>忘记</button>
          <button className="t-btn" style={{ flex: 1 }} disabled={busy || !current} onClick={() => handleReview('remembered')}>记住</button>
        </div>
      </div>
    </div>
  );
}
