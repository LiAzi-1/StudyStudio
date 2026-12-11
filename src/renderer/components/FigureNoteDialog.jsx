import React, { useEffect, useMemo, useState } from 'react';

/**
 * 把（一张或多张）图示 PNG 插入到某篇笔记：可选已有笔记，也可新建一篇。
 * 插入方式：先逐张存图片到 note-assets（note.addImage），再把 `![图注](url)` 追加到正文。
 * 支持 draft = { dataUrl, title } 或 draft = { figures:[{dataUrl,title}], bodyText }。
 */
export default function FigureNoteDialog({ draft, onClose, onDone }) {
  const parts = Array.isArray(draft?.parts) ? draft.parts : null;
  const figures = useMemo(() => {
    if (!draft) return [];
    if (parts) return parts.filter((p) => p && p.kind === 'figure' && p.dataUrl).map((p, index) => ({ dataUrl: p.dataUrl, title: p.title || `图 ${index + 1}` }));
    if (Array.isArray(draft.figures) && draft.figures.length) {
      return draft.figures
        .filter((item) => item && item.dataUrl)
        .map((item, index) => ({ dataUrl: item.dataUrl, title: item.title || `图 ${index + 1}` }));
    }
    if (draft.dataUrl) return [{ dataUrl: draft.dataUrl, title: draft.title || '图示' }];
    return [];
  }, [draft, parts]);
  const bodyText = String(draft?.bodyText || '').trim();
  const open = parts ? parts.length > 0 : figures.length > 0;

  const [notes, setNotes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [newTitle, setNewTitle] = useState('图示笔记');

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setNewTitle(draft?.title || (figures.length > 1 ? '解题插图笔记' : '图示笔记'));
    setError('');
    setLoading(true);
    (async () => {
      try {
        const res = await window.openexam?.note?.list?.({ limit: 50 });
        if (alive) setNotes(res?.items || []);
      } catch (err) {
        if (alive) setError(err?.message || '读取笔记失败');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [open, draft, figures.length]);

  const insertTo = async (noteId, title) => {
    if (busy || !noteId) return;
    setBusy(true);
    setError('');
    try {
      const safeName = (name) => `${(name || '图').replace(/[\\/:*?"<>|]/g, '_')}.png`;
      let block;
      if (parts) {
        // 按讲义顺序：文字块与图片交替写入
        const chunks = [];
        for (const p of parts) {
          if (p.kind === 'text') {
            const t = String(p.value || '').trim();
            if (t) chunks.push(t);
          } else if (p.kind === 'figure' && p.dataUrl) {
            // eslint-disable-next-line no-await-in-loop
            const img = await window.openexam.note.addImage({ noteId, dataUrl: p.dataUrl, name: safeName(p.title) });
            if (!img?.success) throw new Error(img?.error || '保存图片失败');
            chunks.push(`![${p.title || '图示'}](${img.url})`);
          }
        }
        block = chunks.join('\n\n');
      } else {
        const links = [];
        for (const fig of figures) {
          // eslint-disable-next-line no-await-in-loop
          const img = await window.openexam.note.addImage({ noteId, dataUrl: fig.dataUrl, name: safeName(fig.title) });
          if (!img?.success) throw new Error(img?.error || '保存图片失败');
          links.push(`![${fig.title || '图示'}](${img.url})`);
        }
        block = [bodyText, ...links].filter(Boolean).join('\n\n');
      }
      const full = await window.openexam.note.get(noteId);
      const base = String(full?.content || '').replace(/\s*$/, '');
      const next = `${base}${base ? '\n\n' : ''}${block}\n`;
      await window.openexam.note.save({ id: noteId, content: next });
      onDone?.({ noteId, count: figures.length });
    } catch (err) {
      setError(err?.message || '插入失败');
    } finally {
      setBusy(false);
    }
  };

  const createAndInsert = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const created = await window.openexam.note.save({ title: newTitle || '图示笔记', content: `## ${newTitle || '图示'}\n` });
      const id = created?.id;
      if (!id) throw new Error('新建笔记失败');
      setBusy(false);
      await insertTo(id, newTitle || '图示');
    } catch (err) {
      setError(err?.message || '新建笔记失败');
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div
      role="presentation"
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(10,12,18,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
        style={{ width: 760, maxWidth: '94vw', maxHeight: '88vh', background: 'var(--surface)', borderRadius: 14, boxShadow: '0 24px 70px rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
          <strong style={{ fontSize: 13 }}>把{figures.length > 1 ? `${figures.length} 张图` : '图示'}存入笔记</strong>
          <button type="button" onClick={onClose} style={{ marginLeft: 'auto', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', borderRadius: 8, padding: '4px 10px', fontSize: 12, cursor: 'pointer' }}>关闭</button>
        </div>
        <div style={{ display: 'flex', gap: 14, padding: 16, overflow: 'auto' }}>
          <div style={{ flex: '0 0 44%', display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 460, overflow: 'auto' }}>
            {figures.map((fig, index) => (
              <div key={index} style={{ border: '1px solid var(--line)', borderRadius: 10, overflow: 'hidden', background: '#fff' }}>
                <img src={fig.dataUrl} alt={fig.title} style={{ display: 'block', width: '100%', objectFit: 'contain' }} />
                <div style={{ fontSize: 10.5, color: 'var(--muted)', padding: '4px 8px', background: 'var(--surface-soft)' }}>{fig.title}</div>
              </div>
            ))}
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>将作为 PNG 存入所选笔记的图片资产。</div>
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
                placeholder="新建笔记标题"
                style={{ flex: 1, minWidth: 0, padding: '6px 8px', borderRadius: 7, border: '1px solid var(--line)', background: 'var(--surface-soft)', color: 'var(--text)', fontSize: 12 }}
              />
              <button type="button" disabled={busy} onClick={createAndInsert} style={{ border: '1px solid var(--accent)', background: 'var(--accent)', color: '#fff', borderRadius: 8, padding: '6px 12px', fontSize: 12, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}>
                新建并插入
              </button>
            </div>
            {bodyText ? <div style={{ fontSize: 11, color: 'var(--muted)' }}>会连同讲义正文一起写入所选笔记。</div> : null}
            <div style={{ fontSize: 11, color: 'var(--muted)' }}>或选择已有笔记：</div>
            <div style={{ flex: 1, minHeight: 160, maxHeight: 360, overflow: 'auto', border: '1px solid var(--line)', borderRadius: 10 }}>
              {loading ? (
                <div style={{ padding: 16, fontSize: 12, color: 'var(--muted)' }}>加载中…</div>
              ) : notes.length === 0 ? (
                <div style={{ padding: 16, fontSize: 12, color: 'var(--muted)' }}>还没有笔记，直接在上方新建一篇。</div>
              ) : notes.map((note) => (
                <button
                  key={note.id}
                  type="button"
                  disabled={busy}
                  onClick={() => insertTo(note.id, note.title || '图示')}
                  style={{ display: 'block', width: '100%', textAlign: 'left', padding: '9px 12px', border: 'none', borderBottom: '1px solid var(--line)', background: 'transparent', color: 'var(--text)', cursor: busy ? 'wait' : 'pointer', fontSize: 12 }}
                >
                  <strong style={{ fontWeight: 600 }}>{note.title || '未命名笔记'}</strong>
                  <span style={{ marginLeft: 8, color: 'var(--muted)', fontSize: 10.5 }}>{note.subjectName || ''} {note.updatedAt ? String(note.updatedAt).slice(0, 10) : ''}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
        {error ? <div style={{ padding: '8px 16px', color: 'var(--danger, #dc2626)', fontSize: 12, borderTop: '1px solid var(--line)' }}>{error}</div> : null}
      </div>
    </div>
  );
}
