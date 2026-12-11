import React, { useEffect, useState } from 'react';

/**
 * 轻量题目字段校正弹窗（AI 为主、人工只做最小纠错）。
 *
 * 两种模式：
 * - taxonomy：改科目 / 模块（子类别）/ 章节 / 知识点，专治 AI 分类判错；
 * - content ：改题干 / 选项 / 答案 / 解析，专治 AI 识题、教材取题的识别文本错误。
 *
 * 只负责表单与校验，具体落库交给调用方的 onSave(payload)；
 * onSave 返回 false 视为保存失败（保留弹窗），抛错时展示错误信息，成功则关闭。
 */

const overlayStyle = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000, padding: 20,
};
const modalStyle = {
  width: 'min(680px, 100%)', maxHeight: '86vh', overflowY: 'auto',
  background: 'var(--surface)', borderRadius: 14, border: '1px solid var(--line)',
  padding: '18px 20px', boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
};
const labelStyle = { display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--muted)', margin: '12px 0 5px' };
const inputStyle = {
  width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: 8,
  border: '1px solid var(--line)', background: 'var(--surface-elevated)', color: 'var(--text)',
  fontSize: 13, fontFamily: 'inherit',
};
const areaStyle = { ...inputStyle, minHeight: 84, resize: 'vertical', lineHeight: 1.6 };

const optionsToText = (options) => (Array.isArray(options) ? options : [])
  .map((opt) => `${String(opt.key || '').toUpperCase()}. ${opt.content || ''}`)
  .join('\n');

const textToOptions = (text) => String(text || '')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line, index) => {
    const matched = line.match(/^([A-Za-z])\s*[.．、)）:：]?\s*([\s\S]*)$/);
    if (matched) return { key: matched[1].toUpperCase(), content: matched[2].trim() };
    return { key: String.fromCharCode(65 + index), content: line };
  });

const tagsToText = (tags) => (Array.isArray(tags) ? tags.join('、') : String(tags || ''));

export default function QuestionFieldEditorDialog({
  open,
  mode = 'content',
  question,
  subCategoryOptions = [],
  chapterOptions = [],
  onSave,
  onClose,
}) {
  const [form, setForm] = useState({
    category: '', subCategory: '', chapter: '', tagsText: '',
    content: '', optionsText: '', answer: '', analysis: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !question) return;
    setError('');
    setBusy(false);
    setForm({
      category: String(question.category || ''),
      subCategory: String(question.sub_category || question.subCategory || ''),
      chapter: String(question.chapter || ''),
      tagsText: tagsToText(question.tags),
      content: String(question.content || ''),
      optionsText: optionsToText(question.options),
      answer: String(question.answer || ''),
      analysis: String(question.analysis || ''),
    });
  }, [open, question]);

  if (!open || !question) return null;

  const set = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));

  const submit = async () => {
    if (busy) return;
    if (mode === 'content' && !form.content.trim()) {
      setError('题干不能为空');
      return;
    }
    if (mode === 'taxonomy' && !form.category.trim()) {
      setError('科目不能为空');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload = mode === 'taxonomy'
        ? {
            id: question.id,
            category: form.category.trim(),
            subCategory: form.subCategory.trim(),
            chapter: form.chapter.trim(),
            tags: form.tagsText,
          }
        : {
            id: question.id,
            content: form.content,
            options: textToOptions(form.optionsText),
            answer: form.answer,
            analysis: form.analysis,
          };
      const result = await onSave(payload);
      if (result === false) {
        setError('保存失败，请重试');
        return;
      }
      onClose?.();
    } catch (err) {
      setError(err?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'taxonomy' ? '校正题目分类' : '校正题目内容';

  return (
    <div style={overlayStyle} onClick={() => { if (!busy) onClose?.(); }}>
      <div style={modalStyle} onClick={(event) => event.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>{title}</h3>
          <button
            type="button"
            onClick={() => { if (!busy) onClose?.(); }}
            style={{ border: 'none', background: 'transparent', color: 'var(--muted)', fontSize: 18, cursor: 'pointer', lineHeight: 1 }}
            aria-label="关闭"
          >×</button>
        </div>
        <p style={{ margin: '6px 0 2px', fontSize: 11.5, lineHeight: 1.6, color: 'var(--muted)' }}>
          {mode === 'taxonomy'
            ? 'AI 分错或没分出来的题，在这里手动改一下即可，无需重跑整卷。'
            : '只改识别出来的文字错误；如题干含图片，改文字后会按纯文本重新生成，图片会丢失。'}
        </p>

        {mode === 'taxonomy' ? (
          <>
            <label style={labelStyle}>科目</label>
            <input style={inputStyle} value={form.category} onChange={(event) => set('category', event.target.value)} placeholder="如 math / english / major" />
            <label style={labelStyle}>模块（子类别）</label>
            <input style={inputStyle} list="qfe-subcategory" value={form.subCategory} onChange={(event) => set('subCategory', event.target.value)} placeholder="如 ziliao / 专业课模块" />
            <datalist id="qfe-subcategory">
              {subCategoryOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </datalist>
            <label style={labelStyle}>章节</label>
            <input style={inputStyle} list="qfe-chapter" value={form.chapter} onChange={(event) => set('chapter', event.target.value)} placeholder="章节标题，可从已有章节里选" />
            <datalist id="qfe-chapter">
              {chapterOptions.map((chapter) => <option key={chapter} value={chapter} />)}
            </datalist>
            <label style={labelStyle}>知识点（用、分隔）</label>
            <input style={inputStyle} value={form.tagsText} onChange={(event) => set('tagsText', event.target.value)} placeholder="如 洛必达法则、极限" />
          </>
        ) : (
          <>
            <label style={labelStyle}>题干</label>
            <textarea style={areaStyle} value={form.content} onChange={(event) => set('content', event.target.value)} />
            <label style={labelStyle}>选项（每行一个，如 A. 内容）</label>
            <textarea style={areaStyle} value={form.optionsText} onChange={(event) => set('optionsText', event.target.value)} placeholder={'A. 选项一\nB. 选项二'} />
            <label style={labelStyle}>答案</label>
            <input style={inputStyle} value={form.answer} onChange={(event) => set('answer', event.target.value)} />
            <label style={labelStyle}>解析</label>
            <textarea style={areaStyle} value={form.analysis} onChange={(event) => set('analysis', event.target.value)} />
          </>
        )}

        {error ? (
          <div style={{ marginTop: 12, padding: '8px 10px', borderRadius: 7, background: 'var(--danger-soft, #fee2e2)', color: 'var(--danger, #b91c1c)', fontSize: 12 }}>{error}</div>
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button
            type="button"
            onClick={() => { if (!busy) onClose?.(); }}
            disabled={busy}
            style={{ padding: '7px 16px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
          >取消</button>
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            style={{ padding: '7px 16px', borderRadius: 8, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 13, fontWeight: 600, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}
          >{busy ? '保存中…' : '保存'}</button>
        </div>
      </div>
    </div>
  );
}
