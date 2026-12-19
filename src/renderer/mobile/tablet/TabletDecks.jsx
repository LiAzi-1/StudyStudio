import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板背词三栏：左 词库目录 / 中 单词卡片详情 / 右 逐词跟打面板。
 * 大屏左右对照，背词不切换页面。M1 先落地浏览 + 跟打展示，完整跟打判分交互后续接入。
 */
export default function TabletDecks({ onNavigate, refreshKey = 0 }) {
  const [decks, setDecks] = useState([]);
  const [deckId, setDeckId] = useState('');
  const [cards, setCards] = useState([]);
  const [cardIndex, setCardIndex] = useState(0);
  const [card, setCard] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.decks().then((res) => {
      const list = res?.decks || [];
      setDecks(list);
      if (list.length && !deckId) setDeckId(list[0].id);
    }).finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  useEffect(() => {
    if (!deckId) return;
    api.cards(deckId, 0, '', '').then((res) => {
      const list = res?.items || [];
      setCards(list);
      setCardIndex(0);
    });
  }, [deckId, refreshKey]);

  useEffect(() => {
    const current = cards[cardIndex];
    if (!current) { setCard(null); return; }
    setCard(current);
    // 拉取详情（acceptedAnswers 等），失败则用列表数据兜底
    api.card(current.id).then((detail) => setCard({ ...current, ...detail })).catch(() => {});
  }, [cards, cardIndex]);

  const target = (card?.exampleEn || card?.focusEn || '').trim();
  const words = target.split(/\s+/).filter(Boolean);

  return (
    <div className="t-cols">
      {/* 左：词库目录 */}
      <div className="t-col" style={{ flex: '0 0 210px' }}>
        <div className="t-col-head"><span className="l">词库目录</span></div>
        <div className="t-col-body t-tree">
          {loading ? <p style={{ color: 'var(--m-muted)', fontSize: 12 }}>加载中…</p> : decks.map((d) => (
            <div key={d.id}>
              <div
                className={`t-tree-item${deckId === d.id ? ' active' : ''}`}
                onClick={() => setDeckId(d.id)}
                style={{ paddingLeft: 8 }}
              >
                <span className="dot" />
                <span style={{ flex: 1 }}>{d.name}</span>
                <span style={{ fontSize: 10, color: 'var(--m-muted-2)', fontFamily: 'var(--m-serif)' }}>{d.cardCount || 0}</span>
              </div>
            </div>
          ))}
          {!loading && !decks.length ? <p style={{ color: 'var(--m-muted-2)', fontSize: 11 }}>暂无词库，去桌面端添加</p> : null}
          <div className="t-divider" />
          <div style={{ fontSize: 11, color: 'var(--m-muted-2)', lineHeight: 1.6 }}>
            共 <b style={{ color: 'var(--m-accent)' }}>{cards.length}</b> 张卡片
          </div>
        </div>
      </div>

      {/* 中：卡片详情 */}
      <div className="t-col" style={{ flex: 1 }}>
        <div className="t-col-head">
          <span className="l">单词卡片 · {cards.length ? `${cardIndex + 1} / ${cards.length}` : '-'}</span>
          <span className="r" style={{ display: 'flex', gap: 12 }}>
            <span onClick={() => setCardIndex((i) => Math.max(0, i - 1))} style={{ cursor: 'pointer' }}>‹</span>
            <span onClick={() => setCardIndex((i) => Math.min(cards.length - 1, i + 1))} style={{ cursor: 'pointer' }}>›</span>
          </span>
        </div>
        <div className="t-col-body">
          {card ? (
            <>
              <span className="t-chip on" style={{ marginBottom: 8 }}>{card.tag || '生词'}</span>
              <div className="t-word-en" style={{ marginTop: 8 }}>{card.focusEn || '-'}</div>
              <div className="t-word-ph">
                {card.hintZh ? `/${card.hintZh}/` : ''}
                <span className="play">▷ 英音</span><span className="play">▷ 美音</span>
              </div>
              <div className="t-word-zh">{card.promptZh || '暂无释义'}</div>
              <div style={{ display: 'flex', gap: 6, margin: '10px 0' }}>
                <span className="t-chip on">写作词汇</span>
                <span className="t-chip">真题高频</span>
              </div>
              <div className="t-sec-label">真题例句</div>
              <div className="t-ex">
                <div className="en">{card.exampleEn || '暂无例句'}</div>
                <div className="zh">{card.promptZh ? `释义：${card.promptZh}` : ''}</div>
              </div>
              {Array.isArray(card.acceptedAnswers) && card.acceptedAnswers.length ? (
                <>
                  <div className="t-sec-label">近义表达（参考）</div>
                  <div className="t-ex" style={{ borderLeftColor: 'var(--m-sky)' }}>
                    <div className="en">{card.acceptedAnswers.join(' · ')}</div>
                  </div>
                </>
              ) : null}
            </>
          ) : (
            <p style={{ color: 'var(--m-muted)', fontSize: 12 }}>选择左侧词库开始背词</p>
          )}
        </div>
      </div>

      {/* 右：跟打面板 */}
      <div className="t-col transparent" style={{ flex: '0 0 250px', display: 'flex', flexDirection: 'column' }}>
        <div className="t-shadow-panel">
          <div className="t-sp-title">逐词跟打</div>
          <div className="t-sp-sub">第 1 / {words.length || 1} 词 · 空格提交</div>
          <div className="t-sp-target">
            {target ? (
              words.map((w, i) => (
                <span key={i} className={i === 0 ? 'cur' : (i < 0 ? 'done' : '')}>{w} </span>
              ))
            ) : <span style={{ color: 'var(--m-muted-2)' }}>加载中…</span>}
          </div>
          <div className="t-sp-zh">{card?.promptZh || ''}</div>
          <div className="t-sp-words">
            {words.slice(0, 6).map((w, i) => (
              <span key={i} className={`w ${i === 0 ? 'cur' : ''}`}>{w.length > 10 ? w.slice(0, 9) + '…' : w}</span>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            <span className="t-chip on">✓ 对 0</span>
            <span className="t-chip" style={{ color: 'var(--m-red)' }}>✗ 错 0</span>
          </div>
          <div style={{ fontSize: 10, color: 'var(--m-muted-2)', marginBottom: 6 }}>输入当前单词</div>
          <input className="t-sp-input" placeholder="在此输入…" />
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="t-btn ghost" style={{ flex: 1 }} onClick={() => onNavigate('list')}>小测</button>
          <button className="t-btn" style={{ flex: 1 }} onClick={() => onNavigate('shadow')}>下一词</button>
        </div>
      </div>
    </div>
  );
}
