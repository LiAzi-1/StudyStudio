import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板「长难句」页，对齐桌面 SentenceTab 的结构与交互：
 * 左侧长难句列表（来源卷 / 练习次数）+ 右侧练习区：
 * 原句 → 成分拆解（AI 优先/规则兜底/缓存）→ 英译中输入 → AI 评分（0-100 + 点评）。
 * 练习只自查，不写复习进度（与桌面同口径）。
 */

function renderParseBlocks(data) {
  const parse = data?.parse || {};
  const main = Array.isArray(parse.main) ? parse.main : [];
  const parts = Array.isArray(parse.parts) ? parse.parts : [];
  return { parse, main, parts };
}

function SentenceBreakdownView({ busy, data, error, onRetry, hasRun }) {
  if (!hasRun) {
    return (
      <button type="button" className="m-extra-btn t-sb-run" onClick={onRetry}>
        拆解句子成分
      </button>
    );
  }
  if (busy) return <div className="m-hint t-sb-hint">拆解中…</div>;
  if (error) {
    return (
      <div className="m-hint t-sb-hint">
        <span className="t-sb-err">{error}</span>
        <button type="button" className="m-extra-btn" onClick={onRetry}>重试</button>
      </div>
    );
  }
  const { parse, main, parts } = renderParseBlocks(data);
  return (
    <div className="t-sb">
      <div className="t-sb-meta">
        {data.mode === 'ai' ? 'AI 解析' : String(data.mode || '').startsWith('cache') ? '缓存' : '规则解析'}
      </div>
      {main.length ? (
        <div className="m-sb-main">
          {main.map((piece, index) => (
            <span className="m-sb-role" key={`${piece.r}-${index}`}>
              <b>{piece.r}</b>
              <span>{piece.t}</span>
            </span>
          ))}
        </div>
      ) : null}
      {parse.zh ? <p className="m-sb-zh">{parse.zh}</p> : null}
      {parts.length ? (
        <ul className="m-sb-parts">
          {parts.map((piece, index) => (
            <li key={`${piece.r}-${index}`}>
              <b>{piece.r}</b> {piece.t}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default function TabletSentence() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [active, setActive] = useState(null);

  const [sbBusy, setSbBusy] = useState(false);
  const [sbData, setSbData] = useState(null);
  const [sbError, setSbError] = useState('');
  const [sbHasRun, setSbHasRun] = useState(false);

  const [draft, setDraft] = useState('');
  const [grade, setGrade] = useState(null);
  const [grading, setGrading] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.paperSentences(30)
      .then((res) => {
        if (!alive) return;
        const data = res?.data ?? res;
        setItems(Array.isArray(data?.items) ? data.items : []);
      })
      .catch((err) => { if (alive) setError(err?.message || '长难句加载失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const runParse = async () => {
    if (!active?.id) return;
    setSbBusy(true);
    setSbError('');
    setSbHasRun(true);
    try {
      const res = await api.parseSentence(active.id);
      const data = res?.data ?? res;
      if (data?.ok === false) throw new Error(data.message || '拆解失败');
      setSbData(data);
    } catch (err) {
      setSbError(err?.message || '拆解失败');
      setSbData(null);
    } finally {
      setSbBusy(false);
    }
  };

  const open = (item) => {
    setActive(item);
    setDraft('');
    setGrade(null);
    setSbData(null);
    setSbError('');
    setSbHasRun(false);
    setSbBusy(false);
  };

  const submit = async () => {
    if (!active?.id || !draft.trim() || grading) return;
    setGrading(true);
    setGrade(null);
    try {
      const res = await api.gradeSentence(active.id, draft.trim());
      const data = res?.data ?? res;
      setGrade(data?.ok === false ? { error: data.message || '评分失败' } : data);
    } catch (err) {
      setGrade({ error: err?.message || '评分失败' });
    } finally {
      setGrading(false);
    }
  };

  return (
    <div className="t-sent-page">
      <div className="t-decks-head">
        <span className="t-decks-title">长难句</span>
        <span className="m-hint">成分拆解 + 英译中练习（只自查，不写复习进度）</span>
      </div>
      {error ? <div className="m-error">{error}</div> : null}
      {loading ? <div className="m-hint">加载中…</div> : items.length === 0 ? (
        <div className="m-hint">还没有长难句。在真题卷阅读里选中句子并标记为「长难句」，之后就会出现在这里。</div>
      ) : (
        <div className="t-sent-body">
          <div className="t-sent-list">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`t-sent-item${active?.id === item.id ? ' is-on' : ''}`}
                onClick={() => open(item)}
              >
                <span className="t-sent-item-text">{String(item.text || '').slice(0, 90)}</span>
                <span className="t-sent-item-meta">
                  {item.paperTitle || ''} · {item.practiceCount ? `练过 ${item.practiceCount} 次` : '未练习'}
                </span>
              </button>
            ))}
          </div>
          <div className="t-sent-practice">
            {active ? (
              <>
                <p className="t-sent-en">{active.text}</p>
                <SentenceBreakdownView
                  busy={sbBusy}
                  data={sbData}
                  error={sbError}
                  onRetry={runParse}
                  hasRun={sbHasRun}
                />
                <textarea
                  className="t-import-textarea t-sent-input"
                  rows={3}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="写下你的中文翻译"
                />
                <div className="t-sent-actions">
                  <button
                    type="button"
                    className="m-btn primary"
                    disabled={grading || !draft.trim()}
                    onClick={submit}
                  >
                    {grading ? '评分中…' : 'AI 评分'}
                  </button>
                </div>
                {grade ? (grade.error ? (
                  <div className="m-hint t-sent-grade-err">{grade.error}</div>
                ) : (
                  <div className="m-hint t-sent-grade">
                    得分：<b>{grade.score}</b> · {grade.comment || '—'}
                  </div>
                )) : null}
              </>
            ) : (
              <div className="m-hint">选择一条长难句开始：右侧会显示成分拆解，并可写下中文翻译让 AI 评分。</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}