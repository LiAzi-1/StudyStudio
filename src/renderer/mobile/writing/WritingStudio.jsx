import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TEMPLATES, fillSlots } from '../../pages/english/writingContent.js';
import WritingEssay, { THEME_COLORS } from './WritingEssay.jsx';
import { api } from '../api.js';
import '../../pages/english/writing-pane.css';
import './writing-mobile.css';

/**
 * 移动端写作 = 桌面 WritingPane 的完整复刻：
 * 模板图谱 / 逐句精讲 + 阅读·跟打·逐句练习 + 挖空替换栏 + 选词入积累本 + 模板导入。
 * 数据经互通网关，与桌面共用 writing service（同一批卡片、同一份标记）。
 */

const VIEWS = [
  { id: 'templates', label: '模板图谱' },
  { id: 'sentences', label: '逐句精讲' },
];

export default function WritingStudio({ onOpenLibrary, refreshKey = 0 }) {
  const [view, setView] = useState('templates');
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id);
  const [level, setLevel] = useState('advanced');
  const [readMode, setReadMode] = useState('read');
  const [openSlots, setOpenSlots] = useState([]);
  const [topicOverride, setTopicOverride] = useState(null);
  const [imported, setImported] = useState([]);
  const [marks, setMarks] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importJsonText, setImportJsonText] = useState('');
  const [importPreview, setImportPreview] = useState(null);
  const [importSource, setImportSource] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importQuality, setImportQuality] = useState(null);

  const templates = useMemo(() => {
    const map = new Map();
    TEMPLATES.forEach((item) => map.set(item.id, item));
    imported.forEach((item) => map.set(item.id, item));
    return [...map.values()];
  }, [imported]);

  const builtinIds = useMemo(() => new Set(TEMPLATES.map((item) => item.id)), []);
  const template = useMemo(
    () => templates.find((item) => item.id === templateId) || templates[0],
    [templates, templateId],
  );
  const mapping = { ...(template.demo?.mapping || {}), ...(topicOverride?.values || {}) };
  const themeColor = template.themeColor || THEME_COLORS[template.id] || '#5b8cff';

  const topicList = template.slotExamples?.length
    ? [
      { label: template.demo?.topicTitle || template.title, values: template.demo?.mapping || {} },
      ...template.slotExamples,
    ]
    : [];
  const currentTopicIndex = topicOverride
    ? Math.max(0, topicList.findIndex((item) => item.label === topicOverride.label))
    : 0;
  const selectTopic = (index) => {
    setTopicOverride(index === 0 ? null : template.slotExamples[index - 1]);
  };
  const gotoTopic = (delta) => {
    if (topicList.length < 2) return;
    const size = topicList.length;
    selectTopic(((currentTopicIndex + delta) % size + size) % size);
  };

  const slotZh = (key) => {
    if (topicOverride?.valuesZh && topicOverride.valuesZh[key]) return topicOverride.valuesZh[key];
    if (template.demo?.mappingZh && template.demo.mappingZh[key]) return template.demo.mappingZh[key];
    if (key === 'A' || key === 'B') {
      const label = String(topicOverride?.label || template.demo?.topicTitle || '').replace(/（.*?）|\(.*?\)/g, '');
      const halves = label.split(/\s*[\/／]\s*/).map((item) => item.trim()).filter(Boolean);
      if (halves.length >= 2) return key === 'A' ? halves[0] : halves[1];
    }
    return '';
  };

  const jumpToBlock = (seg) => {
    document.getElementById(`wp-block-${template.id}-${seg}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const loadMarks = useCallback(async () => {
    try {
      const data = await api.writingMarks();
      setMarks(data?.marks || []);
    } catch {
      /* 离线或未配对时静默 */
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const data = await api.writingTemplates();
      setImported(data?.templates || []);
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    loadMarks();
    loadTemplates();
  }, [loadMarks, loadTemplates, refreshKey]);

  useEffect(() => {
    setOpenSlots([]);
    setTopicOverride(null);
  }, [template.id]);

  useEffect(() => {
    if (!dialog && !importOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (dialog && !busy) setDialog(null);
      if (importOpen && !importBusy) setImportOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [dialog, importOpen, busy, importBusy]);

  const notify = (text) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2600);
  };

  const toggleSlot = (sentence, key) => {
    const id = `${sentence.id}:${key}`;
    setOpenSlots((prev) => {
      if (prev.some((item) => item.id === id)) return prev.filter((item) => item.id !== id);
      return [...prev, {
        id,
        key,
        sentenceLabel: `第${sentence.block}段 · ${sentence.functionTag}`,
      }];
    });
  };

  const pickTemplate = (id) => {
    setTemplateId(id);
    setView('sentences');
  };

  const openMarkDialog = (focus, sentenceObj, category = 'writing') => {
    const text = String(focus || '').trim();
    if (!text) return;
    setError('');
    setDialog({
      focus: text,
      hintZh: '',
      example: fillSlots(sentenceObj[level], mapping),
      essayRef: template.title,
      sentenceLabel: `第${sentenceObj.block}段·${sentenceObj.functionTag}`,
      note: '',
      category,
    });
  };

  const submitDialog = async () => {
    if (!dialog) return;
    if (!String(dialog.hintZh || '').trim()) {
      setError('请先填写中文释义');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.writingAddWord({
        focusEn: dialog.focus,
        hintZh: dialog.hintZh,
        exampleEn: dialog.example,
        sourceKind: 'sentence',
        sourceId: '',
        essayRef: dialog.essayRef,
        sentenceLabel: dialog.sentenceLabel,
        note: dialog.note,
        category: dialog.category || 'writing',
      });
      await loadMarks();
      notify(`已加入积累本 · 出自 ${dialog.essayRef}`);
      setDialog(null);
    } catch (err) {
      setError(err?.message || '加入失败');
    } finally {
      setBusy(false);
    }
  };

  const removeMark = async (markId) => {
    try {
      const data = await api.writingRemoveWord(markId);
      await loadMarks();
      notify(data?.cardRemoved ? '已移除标记（无其他引用，卡片已删）' : '已移除标记（卡片保留）');
    } catch (err) {
      setError(err?.message || '移除失败');
    }
  };

  const removeTemplate = async (event, id) => {
    event.stopPropagation();
    if (!window.confirm('删除这个导入模板？')) return;
    try {
      await api.writingDeleteTemplate(id);
      await loadTemplates();
      if (templateId === id) setTemplateId(TEMPLATES[0].id);
      notify('已删除模板');
    } catch (err) {
      setError(err?.message || '删除失败');
    }
  };

  const resetImport = () => {
    setImportText('');
    setImportJsonText('');
    setImportPreview(null);
    setImportQuality(null);
    setImportSource('');
    setImportError('');
  };

  const setPreview = (obj, source = '', quality = null) => {
    setImportPreview(obj);
    setImportJsonText(JSON.stringify(obj, null, 2));
    setImportQuality(quality || obj?.quality || null);
    if (source) setImportSource(source);
  };

  const onPickFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportError('');
    setImportSource(file.name);
    try {
      if (/\.docx$/i.test(file.name)) {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const base64 = String(dataUrl).split(',')[1] || '';
        const data = await api.writingExtractDocx(base64);
        setImportText(data?.text || '');
      } else {
        const text = await file.text();
        setImportText(text);
      }
    } catch (err) {
      setImportError(err?.message || '读取文件失败');
    }
    event.target.value = '';
  };

  const parseImport = async () => {
    const raw = importText.trim();
    if (!raw) {
      setImportError('请先粘贴模板文本，或选择一个文件');
      return;
    }
    setImportBusy(true);
    setImportError('');
    try {
      if (raw.startsWith('{')) {
        const obj = JSON.parse(raw);
        setPreview(obj, importSource, obj?.quality || null);
      } else {
        const data = await api.writingParse(raw);
        setPreview(data?.template, importSource, data?.quality || null);
      }
    } catch (err) {
      setImportError(err?.message || '解析失败');
    } finally {
      setImportBusy(false);
    }
  };

  const autoImportRun = async () => {
    const raw = importText.trim();
    if (!raw) {
      setImportError('请先粘贴模板文本，或选择一个文件');
      return;
    }
    setImportBusy(true);
    setImportError('');
    try {
      const data = await api.writingAutoImport(raw, importSource);
      if (data?.imported) {
        await loadTemplates();
        setTemplateId(data?.template?.id || templateId);
        setView('sentences');
        setImportOpen(false);
        resetImport();
        notify(`已自动导入：${data?.template?.title || ''}`);
        return;
      }
      setPreview(data?.template, importSource, data?.quality || null);
      const issues = data?.quality?.issues || [];
      setImportError(issues.length
        ? `需校对：${issues.join('；')}`
        : '自动导入置信度不足，请校对后再确认');
    } catch (err) {
      setImportError(err?.message || '自动导入失败');
    } finally {
      setImportBusy(false);
    }
  };

  const saveImport = async () => {
    let obj = null;
    try {
      obj = JSON.parse(importJsonText);
    } catch {
      setImportError('模板 JSON 格式错误，请检查后再导入');
      return;
    }
    setImportBusy(true);
    setImportError('');
    try {
      const data = await api.writingImportTemplate(obj, importSource);
      await loadTemplates();
      setTemplateId(data?.template?.id || templateId);
      setView('sentences');
      setImportOpen(false);
      resetImport();
      notify(`已导入模板：${data?.template?.title || obj.title || ''}`);
    } catch (err) {
      setImportError(err?.message || '导入失败');
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <div className={`wp-page wp-mobile ${view === 'sentences' ? 'has-slot-rail' : ''}`}>
      <header className="wp-head">
        <div>
          <h2>写作</h2>
          <p>读模板、拆句式、积累写作词汇；选中英文即可标记。</p>
        </div>
        <div className="wp-head-right">
          <span className="wp-count">已标记 {marks.length} 条</span>
          <button type="button" className="wp-btn" onClick={() => { setImportOpen(true); resetImport(); }}>导入模板</button>
          {onOpenLibrary ? <button type="button" className="wp-btn" onClick={onOpenLibrary}>打开积累本</button> : null}
        </div>
      </header>

      <nav className="wp-tabs">
        {VIEWS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`wp-tab ${view === item.id ? 'is-active' : ''}`}
            onClick={() => setView(item.id)}
          >
            {item.label}
          </button>
        ))}
        <select className="wp-select" value={templateId} onChange={(event) => pickTemplate(event.target.value)}>
          {templates.map((item) => (
            <option key={item.id} value={item.id}>{item.title}</option>
          ))}
        </select>
      </nav>

      {toast ? <div className="wp-toast" role="status">{toast}</div> : null}
      {error ? <div className="wp-error" role="alert">{error}</div> : null}

      <div className="wp-body">
        {view === 'templates' ? (
          <div className="wp-grid">
            {templates.map((item) => {
              const builtin = builtinIds.has(item.id);
              return (
                <div
                  key={item.id}
                  className="wp-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => pickTemplate(item.id)}
                  onKeyDown={(event) => { if (event.key === 'Enter') pickTemplate(item.id); }}
                >
                  <div className="wp-card-top">
                    <strong>{item.title}</strong>
                    <span className="wp-chip">{builtin ? item.examLevel : '导入'}</span>
                  </div>
                  <span className="wp-card-sub">{item.subtitle}</span>
                  <p className="wp-card-summary">{item.summary}</p>
                  <div className="wp-card-stats">
                    <span>{item.blocks?.length || 0} 段</span>
                    <span>{item.sentences?.length || 0} 句</span>
                    <span>{item.slots?.length || 0} 替换位</span>
                    {builtin ? null : (
                      <button type="button" className="wp-card-del" onClick={(event) => removeTemplate(event, item.id)}>删除</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {view === 'sentences' ? (
          <div className="wp-essay-view">
            <WritingEssay
              template={template}
              level={level}
              setLevel={setLevel}
              marks={marks}
              onRequestMark={openMarkDialog}
              readMode={readMode}
              setReadMode={setReadMode}
              openSlots={openSlots}
              onToggleSlot={toggleSlot}
            />
            <section className="wp-marks">
              <h3>已标记写作词汇（{marks.length}）</h3>
              {marks.length ? (
                <ul>
                  {marks.map((item) => (
                    <li key={item.id}>
                      <span className="wp-mark-word">{item.focusEn}</span>
                      <span className="wp-mark-hint">{item.hintZh}</span>
                      <span className="wp-mark-ref">{item.essayRef}{item.sentenceLabel ? ` · ${item.sentenceLabel}` : ''}</span>
                      <button type="button" className="wp-mark-del" onClick={() => removeMark(item.id)}>移除</button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="wp-muted">还没有标记。阅读模式下选中句中的好词/好词组加入积累本。</p>
              )}
            </section>

            {template.samples?.length ? (
              <details className="wp-more">
                <summary>范文精读（{template.samples.length}）</summary>
                <div className="wp-more-list">
                  {template.samples.map((sample, index) => (
                    <div key={`${sample.title}_${index}`} className="wp-sample">
                      <div className="wp-sample-head">
                        <strong>{sample.title}</strong>
                        <span className="wp-chip">{sample.level}</span>
                      </div>
                      {sample.en ? <p className="wp-sample-en">{sample.en}</p> : null}
                      {sample.zh ? <p className="wp-sample-zh">{sample.zh}</p> : null}
                    </div>
                  ))}
                </div>
              </details>
            ) : null}

            {template.questions?.length ? (
              <details className="wp-more">
                <summary>真题清单（{template.questions.length}）</summary>
                <div className="wp-more-list">
                  {template.questions.map((question, index) => (
                    <div key={`${question.label}_${index}`} className="wp-question">
                      <span className="wp-chip">{question.label}</span>
                      <span>{question.promptZh}</span>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        ) : null}
      </div>

      {view === 'sentences' ? (
        <aside className="wp-essay-side" style={{ '--wp-theme': themeColor }}>
          <div className="wp-side-head">
            <div>
              <span className="wp-side-kicker">替换内容</span>
              <h3>本主题挖空</h3>
            </div>
            <div className="wp-side-actions">
              {openSlots.length ? <button type="button" onClick={() => setOpenSlots([])}>全部收起</button> : null}
              <span className="wp-side-count">{openSlots.length} / {template.slots?.length || 0}</span>
            </div>
          </div>
          <div className="wp-topic-nav">
            <button type="button" className="wp-topic-arrow" onClick={() => gotoTopic(-1)} disabled={topicList.length < 2} aria-label="上一个主题">‹</button>
            {topicList.length ? (
              <label className="wp-topic-select-wrap">
                <select
                  className="wp-topic-select"
                  aria-label="替换主题"
                  value={currentTopicIndex}
                  onChange={(event) => selectTopic(Number(event.target.value))}
                >
                  {topicList.map((topic, index) => (
                    <option key={`${topic.label || 'topic'}_${index}`} value={index}>{topic.label || `话题 ${index + 1}`}</option>
                  ))}
                </select>
              </label>
            ) : (
              <span className="wp-topic-name">{template.demo?.topicTitle || template.title}</span>
            )}
            <button type="button" className="wp-topic-arrow" onClick={() => gotoTopic(1)} disabled={topicList.length < 2} aria-label="下一个主题">›</button>
            {topicList.length ? <span className="wp-topic-index">{currentTopicIndex + 1} / {topicList.length}</span> : null}
          </div>
          <nav className="wp-outline" aria-label="段落导航">
            <span className="wp-outline-label">段落定位</span>
            <div>
              {(template.blocks || []).map((block) => (
                <button
                  key={block.seg}
                  type="button"
                  className={`wp-outline-btn wp-seg-${block.seg}`}
                  title={block.intent}
                  onClick={() => jumpToBlock(block.seg)}
                >
                  {block.role}
                </button>
              ))}
            </div>
          </nav>
          {openSlots.length ? (
            <div className="wp-side-list">
              {openSlots.map((slot) => (
                <div key={slot.id} className="wp-gap-item">
                  <div className="wp-gap-item-head">
                    <span className="wp-gap-key">{slot.key}</span>
                    <button
                      type="button"
                      className="wp-gap-close"
                      aria-label={`收起${slot.key}`}
                      onClick={() => setOpenSlots((prev) => prev.filter((item) => item.id !== slot.id))}
                    >
                      收起
                    </button>
                  </div>
                  <div className="wp-gap-item-body">
                    {slot.key === '金句' && template.goldQuotes?.length ? (
                      <div className="wp-gold-list">
                        {template.goldQuotes.map((quote) => (
                          <div key={quote.label} className="wp-gold-item">
                            <span className="wp-gold-label">{quote.label}</span>
                            <p className="wp-gold-en">{quote.en}</p>
                            <p className="wp-gold-zh">{quote.zh}</p>
                          </div>
                        ))}
                      </div>
                    ) : mapping[slot.key] ? (
                      <>
                        <span className="wp-gap-fill">{mapping[slot.key]}</span>
                        {slotZh(slot.key) ? <div className="wp-gap-zh">{slotZh(slot.key)}</div> : null}
                      </>
                    ) : <span className="wp-muted">待自由发挥：这里需要你自己填</span>}
                  </div>
                  <div className="wp-gap-item-ref" title={slot.sentenceLabel}>{slot.sentenceLabel}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="wp-side-empty">
              <span className="wp-side-empty-mark" aria-hidden="true"><i /><i /><i /></span>
              <strong>从正文选择一个挖空</strong>
              <p>点击带虚线下划线的内容，对应的替换表达会显示在这里。</p>
              <span>可同时展开多个挖空，方便对照。</span>
            </div>
          )}
        </aside>
      ) : null}

      {importOpen ? (
        <div className="wp-modal-mask" onMouseDown={(event) => { if (event.target === event.currentTarget && !importBusy) setImportOpen(false); }}>
          <div className="wp-modal wp-import-modal" role="dialog" aria-modal="true" aria-label="导入作文模板">
            <h3>导入作文模板</h3>
            <p className="wp-muted">粘贴讲义全文（AI 解析）或结构化 JSON；也可选择 .docx / .txt。PDF 请复制文本粘贴。</p>
            <label className="wp-field">
              <span>模板文本 / JSON</span>
              <textarea rows={8} value={importText} placeholder="粘贴模板讲义全文，或粘贴模板 JSON…" onChange={(event) => setImportText(event.target.value)} />
            </label>
            <div className="wp-import-row">
              <label className="wp-btn ghost wp-import-file">
                选择文件
                <input type="file" accept=".docx,.txt,.json" onChange={onPickFile} hidden />
              </label>
              <button type="button" className="wp-btn" disabled={importBusy} onClick={parseImport}>
                {importBusy ? '解析中…' : '解析'}
              </button>
              <button type="button" className="wp-btn" disabled={importBusy} onClick={autoImportRun}>
                {importBusy ? '处理中…' : '自动导入（推荐）'}
              </button>
              {importSource ? <span className="wp-muted">文件：{importSource}</span> : null}
            </div>

            {importPreview ? (
              <>
                <div className="wp-import-summary">
                  已解析：<strong>{importPreview.title}</strong> · {importPreview.sentences?.length || 0} 句 · {importPreview.slots?.length || 0} 替换位
                  {importQuality ? (
                    <span className={`wp-import-quality ${importQuality.needsReview ? 'is-warn' : 'is-ok'}`}>
                      质量 {importQuality.score}/100{importQuality.needsReview ? ' · 需校对' : ' · 可直接导入'}
                    </span>
                  ) : null}
                </div>
                {importQuality?.issues?.length ? (
                  <div className="wp-import-issues">{importQuality.issues.join('；')}</div>
                ) : null}
                <label className="wp-field">
                  <span>模板 JSON（可校对）</span>
                  <textarea rows={12} value={importJsonText} onChange={(event) => setImportJsonText(event.target.value)} />
                </label>
              </>
            ) : null}

            {importError ? <div className="wp-error">{importError}</div> : null}

            <div className="wp-modal-foot">
              <button type="button" className="wp-btn ghost" disabled={importBusy} onClick={() => setImportOpen(false)}>取消</button>
              <button type="button" className="wp-btn" disabled={importBusy || !importPreview} onClick={saveImport}>
                {importBusy ? '导入中…' : '确认导入'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {dialog ? (
        <div className="wp-modal-mask" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setDialog(null); }}>
          <div className="wp-modal" role="dialog" aria-modal="true" aria-label="加入写作词汇">
            <h3>加入写作词汇</h3>
            <label className="wp-field">
              <span>单词 / 词组</span>
              <input value={dialog.focus} onChange={(event) => setDialog({ ...dialog, focus: event.target.value })} />
            </label>
            <label className="wp-field">
              <span>中文释义（必填）</span>
              <input value={dialog.hintZh} placeholder="如：冷静的反思" onChange={(event) => setDialog({ ...dialog, hintZh: event.target.value })} />
            </label>
            <label className="wp-field">
              <span>例句</span>
              <textarea rows={3} value={dialog.example} onChange={(event) => setDialog({ ...dialog, example: event.target.value })} />
            </label>
            <label className="wp-field">
              <span>出自（作文 / 段落）</span>
              <input value={`${dialog.essayRef} · ${dialog.sentenceLabel}`} readOnly />
            </label>
            <label className="wp-field">
              <span>备注（可选）</span>
              <input value={dialog.note} onChange={(event) => setDialog({ ...dialog, note: event.target.value })} />
            </label>
            {error ? <div className="wp-error">{error}</div> : null}
            <div className="wp-modal-foot">
              <button type="button" className="wp-btn ghost" disabled={busy} onClick={() => setDialog(null)}>取消</button>
              <button type="button" className="wp-btn" disabled={busy} onClick={submitDialog}>{busy ? '加入中…' : '确认入库（进积累本）'}</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
