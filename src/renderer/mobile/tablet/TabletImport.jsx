import React, { useState } from 'react';
import { api } from '../api.js';

/**
 * 平板「导入」页，对齐桌面 ImportPane 的 AI 粘贴导入链路：
 * 粘贴文本 → AI 抽取草稿（逐条校验状态）→ 预览确认（可编辑草稿）→ 写入「AI 导入」词库。
 * 重复 focus 自动跳过；未配置 AI 时给出明确提示。
 * 文件选择导入（docx/CSV）为桌面文件系统能力，移动端不复制。
 */

const STATUS_LABEL = {
  ready: '就绪',
  invalid: '校验未过',
  duplicate: '重复',
};

function DraftRow({ draft, index, onChange }) {
  const status = STATUS_LABEL[draft.status] || draft.status || '就绪';
  const isReady = draft.status === 'ready';
  return (
    <div className={`t-imp-draft${isReady ? '' : ' is-bad'}`}>
      <div className="t-imp-draft-head">
        <span className="t-imp-draft-no">#{index + 1}</span>
        <span className={`t-chip${isReady ? '' : ' is-warn'}`}>{status}</span>
        {draft.issue ? <span className="t-imp-draft-issue">{draft.issue}</span> : null}
      </div>
      <input
        className="m-extra-input"
        value={draft.focus || ''}
        onChange={(event) => onChange({ ...draft, focus: event.target.value })}
        placeholder="句型模板（可含 X / +名词 占位符）"
      />
      <input
        className="m-extra-input"
        value={draft.hint || ''}
        onChange={(event) => onChange({ ...draft, hint: event.target.value })}
        placeholder="中文释义"
      />
      {draft.answer ? <div className="t-imp-draft-answer">{draft.answer}</div> : null}
    </div>
  );
}

export default function TabletImport() {
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState([]);
  const [summary, setSummary] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const readyCount = drafts.filter((item) => item.status === 'ready').length;

  const extract = async () => {
    const raw = text.trim();
    if (!raw) { setError('请先粘贴要导入的文本'); return; }
    setBusy(true);
    setError('');
    setMessage('');
    setDrafts([]);
    setSummary(null);
    try {
      const data = await api.importAiExtract(raw);
      const list = Array.isArray(data?.drafts) ? data.drafts : [];
      setDrafts(list);
      setSummary(data?.summary || null);
      if (!list.length) setMessage('没有解析出草稿，请检查文本内容');
    } catch (err) {
      setError(err?.message || 'AI 抽取失败');
    } finally {
      setBusy(false);
    }
  };

  const update = (next, index) => {
    setDrafts((prev) => prev.map((item, i) => (i === index ? next : item)));
  };

  const commit = async () => {
    if (!readyCount || busy) { setError('没有就绪草稿可入库'); return; }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const data = await api.importAiCommit(drafts, 'AI 导入');
      setDrafts([]);
      setText('');
      setSummary((prev) => ({
        ...(prev || {}),
        committed: data?.inserted ?? 0,
        commitSkipped: data?.skipped ?? 0,
        deckName: data?.deckName || 'AI 导入',
      }));
      setMessage(`已入库 ${data?.inserted ?? 0} 条，跳过重复 ${data?.skipped ?? 0} 条`);
    } catch (err) {
      setError(err?.message || '入库失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="t-decks">
      <div className="t-decks-head">
        <span className="t-decks-title">AI 导入词条</span>
        <span className="m-hint">粘贴文本 → AI 切分草稿 → 核对入库</span>
      </div>
      {error ? <div className="m-error">{error}</div> : null}
      {message ? <div className="m-hint">{message}</div> : null}

      <textarea
        className="t-import-textarea"
        rows={8}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={'粘贴包含考点词组/短语的文本，AI 会切分为卡片草稿。\n例如：make a difference 产生影响；……'}
      />

      <div className="t-import-actions">
        <button type="button" className="m-btn primary" disabled={busy || !text.trim()} onClick={extract}>
          {busy ? '抽取中…' : 'AI 抽取草稿'}
        </button>
        {drafts.length ? (
          <button type="button" className="m-btn" disabled={busy || !readyCount} onClick={commit}>
            {busy ? '入库中…' : `入库（就绪 ${readyCount}/${drafts.length}）`}
          </button>
        ) : null}
      </div>

      {summary ? (
        <div className="t-imp-summary">
          <span>草稿 {summary.total ?? drafts.length} 条</span>
          <span>就绪 {summary.ready ?? readyCount}</span>
          {summary.invalid ? <span>校验未过 {summary.invalid}</span> : null}
          {summary.duplicate ? <span>重复 {summary.duplicate}</span> : null}
          {summary.committed != null ? (
            <span className="is-done">
              已入库 {summary.committed} 条 →「{summary.deckName || 'AI 导入'}」词库
            </span>
          ) : null}
        </div>
      ) : null}

      {drafts.length ? (
        <div className="t-imp-list">
          {drafts.map((draft, index) => (
            <DraftRow key={`${index}-${draft.focus || ''}`} draft={draft} index={index} onChange={(next) => update(next, index)} />
          ))}
        </div>
      ) : null}
    </div>
  );
}