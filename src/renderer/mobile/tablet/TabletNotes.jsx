import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板「笔记」页，对齐桌面 Notes.jsx 的结构与交互：
 * 左侧学科树（note:tree）+ 右侧搜索框与笔记卡片流（置顶/摘要/时间/标签）
 * + 详情（标题/标签/正文 Markdown 渲染）+ 编辑/保存/删除/置顶。
 * Obsidian 联动、知识地图、图片上传、AI 整理为桌面本地能力，移动端不复制、不冒充。
 */

function relTime(iso) {
  if (!iso) return '';
  const t = new Date(String(iso).replace(' ', 'T') + (String(iso).includes('Z') ? '' : 'Z'));
  if (Number.isNaN(t.getTime())) return '';
  const diff = Date.now() - t.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  return `${t.getMonth() + 1}/${t.getDate()}`;
}

/** 搜索命中片段：后端用 ⟦⟧ 包关键词（与桌面同协议） */
function Snippet({ text }) {
  if (!text) return null;
  const parts = String(text).split(/(⟦[^⟧]*⟧)/g);
  if (parts.length === 1) return <p className="note-snippet">{text}</p>;
  return (
    <p className="note-snippet">
      {parts.map((part, index) => (
        part.startsWith('⟦') && part.endsWith('⟧')
          ? <mark key={index}>{part.slice(1, -1)}</mark>
          : <React.Fragment key={index}>{part}</React.Fragment>
      ))}
    </p>
  );
}

const MD_HEAD_RE = /^(#{1,3})\s+(.*)$/;

/** 轻量 Markdown 渲染（桌面走 AIMessageContent，移动端复用 m-md 阅读样式） */
function NoteBody({ content }) {
  const blocks = useMemo(() => String(content || '').split(/\n{2,}/), [content]);
  return (
    <div className="m-md">
      {blocks.map((block, index) => {
        const text = block.trim();
        if (!text) return null;
        const head = MD_HEAD_RE.exec(text);
        if (head) {
          const level = head[1].length;
          return <div key={index} className={`m-md-h m-md-h${level}`}>{head[2]}</div>;
        }
        if (text.startsWith('> ')) {
          return <blockquote key={index} className="m-md-quote">{text.replace(/^> ?/gm, '')}</blockquote>;
        }
        if (/^[-*]\s+/m.test(text)) {
          const items = text.split('\n').filter((line) => /^[-*]\s+/.test(line.trim()));
          return (
            <ul key={index} className="m-md-list">
              {items.map((line, i) => <li key={i}>{line.trim().replace(/^[-*]\s+/, '')}</li>)}
            </ul>
          );
        }
        if (/^```/.test(text)) {
          return <pre key={index} className="m-md-pre"><code>{text.replace(/^```\w*\n?/, '').replace(/```$/, '')}</code></pre>;
        }
        return <p key={index} className="m-md-p">{text}</p>;
      })}
    </div>
  );
}

export default function TabletNotes() {
  const [tree, setTree] = useState({ subjects: [] });
  const [activeSubject, setActiveSubject] = useState('');
  const [keyword, setKeyword] = useState('');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = async (kw = keyword, subjectId = activeSubject) => {
    setLoading(true);
    setError('');
    try {
      const trimmed = String(kw || '').trim();
      let data;
      if (trimmed) {
        data = await api.searchNotes(trimmed);
      } else {
        data = await api.notes();
        const list = data?.items || [];
        data = {
          items: subjectId
            ? list.filter((note) => (note.subjectId || '') === subjectId)
            : list,
          total: data?.total ?? list.length,
        };
      }
      const list = (data?.items || []).slice()
        .sort((a, b) => (Boolean(b.pinned) - Boolean(a.pinned))
          || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      setItems(list);
    } catch (err) {
      setError(err?.message || '笔记加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api.noteTree().then((data) => setTree({ subjects: data?.subjects || [] })).catch(() => {});
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; load(); return undefined; }
    const timer = setTimeout(() => load(), 220);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyword, activeSubject]);

  const open = async (note) => {
    setMessage('');
    setEditing(false);
    setError('');
    try {
      const data = await api.note(note.id);
      setDetail(data);
    } catch (err) {
      setError(err?.message || '笔记详情加载失败');
    }
  };

  const save = async () => {
    if (!detail?.id || busy) return;
    setBusy(true);
    setMessage('');
    try {
      await api.updateNote(detail.id, draft);
      const data = await api.note(detail.id);
      setDetail(data);
      setEditing(false);
      setMessage('已保存');
      load();
    } catch (err) {
      setMessage(err?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const pin = async (note) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await api.updateNote(note.id, note.content, { pinned: !note.pinned });
      load();
    } catch (err) {
      setMessage(err?.message || '置顶失败');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (note) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await api.removeNote(note.id);
      if (detail?.id === note.id) setDetail(null);
      load();
      setMessage('已删除');
    } catch (err) {
      setMessage(err?.message || '删除失败');
    } finally {
      setBusy(false);
    }
  };

  if (detail) {
    return (
      <div className="t-decks">
        <div className="t-decks-head">
          <button type="button" className="m-extra-btn" onClick={() => { setDetail(null); setMessage(''); }}>‹ 返回</button>
          <span className="t-decks-title">{detail.title || '无标题笔记'}</span>
          <button type="button" className={`m-extra-btn${detail.pinned ? ' is-on' : ''}`} disabled={busy} onClick={() => pin(detail)}>
            {detail.pinned ? '已置顶' : '置顶'}
          </button>
        </div>
        <div className="t-note-meta">
          {(detail.tags || []).map((tag) => <span key={tag} className="t-chip">{tag}</span>)}
          <span className="t-note-time">{relTime(detail.updatedAt)}</span>
        </div>
        {message ? <div className="m-hint">{message}</div> : null}
        {editing ? (
          <>
            <textarea
              className="t-import-textarea"
              rows={14}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="编辑笔记内容（Markdown）"
            />
            <div className="t-import-actions">
              <button type="button" className="m-btn primary" disabled={busy} onClick={save}>
                {busy ? '保存中…' : '保存'}
              </button>
              <button type="button" className="m-btn" onClick={() => setEditing(false)}>取消</button>
            </div>
          </>
        ) : (
          <>
            <div className="t-note-body"><NoteBody content={detail.content} /></div>
            <div className="t-import-actions">
              <button type="button" className="m-btn" onClick={() => { setDraft(detail.content || ''); setEditing(true); }}>编辑正文</button>
              <button type="button" className="m-btn is-danger" disabled={busy} onClick={() => remove(detail)}>删除</button>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="t-note-layout">
      <aside className="t-note-tree">
        <div className="t-decks-tree-title">学科</div>
        <div className="t-decks-tree-body">
          <button
            type="button"
            className={`t-decks-deckrow${activeSubject === '' ? ' active' : ''}`}
            onClick={() => setActiveSubject('')}
          >
            <span className="w">全部笔记</span>
            <span className="n">{items.length}</span>
          </button>
          {(tree.subjects || []).map((subject) => (
            <button
              key={subject.id || 'none'}
              type="button"
              className={`t-decks-deckrow${activeSubject === subject.id ? ' active' : ''}`}
              onClick={() => setActiveSubject(subject.id)}
            >
              <span className="w">{subject.name}</span>
              <span className="n">{subject.noteCount ?? 0}</span>
            </button>
          ))}
        </div>
      </aside>

      <section className="t-note-main">
        <div className="t-note-search">
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索笔记（标题 / 正文 / 标签）"
          />
        </div>
        {error ? <div className="m-error">{error}</div> : null}
        {message ? <div className="m-hint">{message}</div> : null}
        {loading ? <div className="m-hint">加载中…</div> : items.length === 0 ? (
          <div className="m-hint">没有笔记。可在桌面端或 AI 助教创建。</div>
        ) : (
          <div className="t-note-list">
            {items.map((note) => (
              <button type="button" className="t-note-card" key={note.id} onClick={() => open(note)}>
                <div className="t-note-card-head">
                  {note.pinned ? <span className="t-note-pin">置顶</span> : null}
                  <span className="t-note-title">{note.title || '无标题笔记'}</span>
                  <span className="t-note-time">{relTime(note.updatedAt)}</span>
                </div>
                <Snippet text={note.snippet || note.preview || ''} />
                {(note.tags || []).length ? (
                  <div className="t-note-tags">
                    {note.tags.slice(0, 4).map((tag) => <span key={tag} className="t-chip">{tag}</span>)}
                  </div>
                ) : null}
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}