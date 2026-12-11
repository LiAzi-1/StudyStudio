import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板「真题卷」页，对齐桌面 PaperPane 的阅读结构：
 * 卷列表（标题/段数/标记数/已入库词数）→ 打开卷 → 段落全文阅读，
 * 段内标记按分类着色（生词/熟词僻义/写作词汇），点标记显示详情。
 * 数据与桌面同源（paper_documents/paper_paragraphs/paper_marks）。
 * 导入卷、上传解析卷、标记生词为桌面文件能力，移动端只读不冒充。
 */

const MARK_STYLE = {
  new: { label: '生词', cls: 'is-new' },
  rare: { label: '熟词僻义', cls: 'is-rare' },
  writing: { label: '写作词汇', cls: 'is-writing' },
};

/** 段落按 mark 区间切片渲染：普通文本与标记交替 */
function ParagraphText({ text, marks, onMark }) {
  const pieces = [];
  let cursor = 0;
  const sorted = [...marks].sort((a, b) => a.start - b.start);
  sorted.forEach((mark, index) => {
    if (mark.start > cursor) pieces.push({ text: text.slice(cursor, mark.start), key: `p-${index}` });
    if (mark.end > mark.start) {
      const style = MARK_STYLE[mark.category] || MARK_STYLE.new;
      pieces.push({ text: text.slice(mark.start, mark.end), key: `m-${mark.id || index}`, mark, cls: style.cls, label: style.label });
    }
    cursor = Math.max(cursor, mark.end);
  });
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), key: 'p-end' });

  return (
    <>
      {pieces.map((piece) => piece.mark ? (
        <button
          key={piece.key}
          type="button"
          className={`t-ep-mark ${piece.cls}`}
          onClick={() => onMark(piece.mark)}
          title={`${piece.label} · ${piece.mark.note || ''}`}
        >
          {piece.text}
        </button>
      ) : (
        <React.Fragment key={piece.key}>{piece.text}</React.Fragment>
      ))}
    </>
  );
}

export default function TabletEnglishPapers() {
  const [papers, setPapers] = useState([]);
  const [current, setCurrent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [activeMark, setActiveMark] = useState(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.englishPapers()
      .then((res) => { if (alive) setPapers(res?.items || []); })
      .catch((err) => { if (alive) setError(err?.message || '真题卷加载失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const open = async (paperId) => {
    setOpening(true);
    setError('');
    setActiveMark(null);
    try {
      const data = await api.englishPaper(paperId);
      setCurrent(data);
    } catch (err) {
      setError(err?.message || '打开试卷失败');
    } finally {
      setOpening(false);
    }
  };

  if (current) {
    return (
      <div className="t-decks t-ep-page">
        <div className="t-decks-head">
          <button type="button" className="m-extra-btn" onClick={() => { setCurrent(null); setActiveMark(null); }}>
            ‹ 返回卷列表
          </button>
          <span className="t-decks-title">{current.paper.title}</span>
          <span className="m-hint">{current.markCount} 处标记</span>
        </div>
        {error ? <div className="m-error">{error}</div> : null}
        <div className="t-ep-reader">
          {current.paragraphs.map((para) => (
            <p key={para.id} className={para.isHeading ? 't-ep-heading' : 't-ep-para'}>
              <ParagraphText text={para.text} marks={para.marks} onMark={setActiveMark} />
            </p>
          ))}
        </div>
        {activeMark ? (
          <div className="t-ep-mark-detail">
            <span className={`t-chip ${(MARK_STYLE[activeMark.category] || MARK_STYLE.new).cls}`}>
              {(MARK_STYLE[activeMark.category] || MARK_STYLE.new).label}
            </span>
            <span className="t-ep-mark-text">{activeMark.text}</span>
            {activeMark.note ? <span className="t-ep-mark-note">{activeMark.note}</span> : null}
            <span className="m-hint">{activeMark.cardId ? '已入库' : '未入库'}</span>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="t-decks t-ep-page">
      <div className="t-decks-head">
        <span className="t-decks-title">真题卷</span>
        <span className="m-hint">阅读原文 · 标记词着色（生词 / 熟词僻义 / 写作词汇）</span>
      </div>
      {error ? <div className="m-error">{error}</div> : null}
      {loading ? <div className="m-hint">加载中…</div> : opening ? <div className="m-hint">打开中…</div> : null}
      {!loading && !papers.length ? (
        <div className="m-hint">还没有真题卷。在桌面端「真题卷」里导入 PDF/Word 原文后，会出现在这里。</div>
      ) : null}
      <div className="t-ep-list">
        {papers.map((paper) => (
          <button type="button" className="t-ep-card" key={paper.id} onClick={() => open(paper.id)} disabled={opening}>
            <span className="t-ep-card-kind">{String(paper.kind || 'pdf').toUpperCase()}</span>
            <span className="t-ep-card-info">
              <span className="t-ep-card-title">{paper.title}</span>
              <span className="t-ep-card-sub">
                {paper.paragraphCount} 段 · {paper.markCount} 处标记 · 已入库 {paper.cardCount} 词
              </span>
            </span>
            <span className="t-ep-arrow">›</span>
          </button>
        ))}
      </div>
    </div>
  );
}