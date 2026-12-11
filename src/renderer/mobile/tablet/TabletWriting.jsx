import React, { useEffect, useMemo, useRef, useState } from 'react';
import { TEMPLATES, fillSlots } from '../../pages/english/writingContent.js';
import TypingInput from '../TypingInput.jsx';
import { api } from '../api.js';

/**
 * 平板「写作」页，对齐桌面 WritingPane 的三模式结构：
 * 「阅读」＝挖空句子填值（三档难度）+ 分段卡片（段标签/序号/中文/点拨）
 * 「跟打」＝逐字符打字（音效）+ 中文/点拨揭示 + 进度条 + 上一句/跳过/重新开始
 * 「逐句精讲」＝当前模板全部句子（段号/功能句/三档难度/中文/提示）
 * 数据与桌面同源（writingContent.js + 导入模板接口）。
 * 挖空点击标记→加入卡片库为桌面本地能力，移动端不做、不冒充。
 */

const VIEWS = [
  { id: 'read', label: '阅读' },
  { id: 'shadow', label: '跟打' },
  { id: 'sentences', label: '逐句练习' },
];

const LEVELS = [
  { id: 'advanced', label: '高级' },
  { id: 'standard', label: '稳妥' },
  { id: 'basic', label: '小白' },
];

const SOUND_KEY = 'studystudio:mobile:writing-sound';

function writingSentencesOf(template) {
  if (!template) return [];
  if (Array.isArray(template.sentences) && template.sentences.length) return template.sentences;
  const content = String(template.content || '');
  const pairs = content.split(/\n{2,}/).filter(Boolean);
  return pairs.map((pair, index) => {
    const [en, zh] = pair.split('\n');
    return { id: `${template.id}-s${index}`, block: index + 1, seq: index + 1, functionTag: '', advanced: en || '', zh: zh || '' };
  });
}

function blockRoleOf(template, blockNo) {
  const block = (template?.blocks || []).find((item) => Number(item.seg) === Number(blockNo));
  const role = block?.role || '';
  const intent = block?.intent ? ` · ${block.intent}` : '';
  return role ? `${role}${intent}` : `第${blockNo}段`;
}

export default function TabletWriting() {
  const [view, setView] = useState('read');
  const [templateId, setTemplateId] = useState(TEMPLATES[0]?.id || '');
  const [level, setLevel] = useState('advanced');
  const [imported, setImported] = useState([]);
  const [error, setError] = useState('');

  const [typingIndex, setTypingIndex] = useState(0);
  const [typingValue, setTypingValue] = useState('');
  const [typingFinished, setTypingFinished] = useState(false);
  const [typingRevealed, setTypingRevealed] = useState(false);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem(SOUND_KEY) !== 'off');
  const [zhShown, setZhShown] = useState(true);
  const [tipsShown, setTipsShown] = useState(true);
  const audioPrimedRef = useRef(false);

  useEffect(() => {
    api.writingTemplates()
      .then((res) => {
        const list = res?.templates || res?.items || [];
        setImported(Array.isArray(list)
          ? list.map((item) => ({ ...item, imported: true }))
          : []);
      })
      .catch(() => {});
  }, []);

  const templates = useMemo(() => {
    const map = new Map();
    TEMPLATES.forEach((item) => map.set(item.id, item));
    imported.forEach((item) => map.set(item.id, item));
    return [...map.values()];
  }, [imported]);

  const template = useMemo(
    () => templates.find((item) => item.id === templateId) || templates[0],
    [templates, templateId],
  );
  const sentences = writingSentencesOf(template);
  const mapping = template?.demo?.mapping || {};
  const themeColor = template?.themeColor || '#5b8cff';
  const typingSentence = sentences[typingIndex] || null;
  const targetText = typingSentence?.[level] || typingSentence?.advanced || '';

  const toggleSound = () => {
    setSoundOn((prev) => {
      const next = !prev;
      localStorage.setItem(SOUND_KEY, next ? 'on' : 'off');
      return next;
    });
  };

  const resetTyping = () => {
    setTypingIndex(0);
    setTypingValue('');
    setTypingFinished(false);
    setTypingRevealed(false);
  };

  const nextSentence = () => {
    setTypingValue('');
    setTypingRevealed(false);
    if (typingIndex + 1 >= sentences.length) {
      setTypingFinished(true);
      return;
    }
    setTypingIndex(typingIndex + 1);
  };

  const renderSentence = (sentence) => {
    const raw = String(sentence[level] || sentence.advanced || sentence.standard || sentence.basic || '');
    try {
      return fillSlots(raw, mapping);
    } catch {
      return raw;
    }
  };

  const playKey = (matched) => { if (soundOn) (matched ? requireKeySound().ok : requireKeySound().err)(); };
  function requireKeySound() {
    // 动态引用 typingFx：跟打开启时唤醒音频上下文
    if (!audioPrimedRef.current) {
      audioPrimedRef.current = true;
      import('../../lib/typingFx.js').then((fx) => fx.primeAudio());
    }
    return {
      ok: () => import('../../lib/typingFx.js').then((fx) => fx.playKey()),
      err: () => import('../../lib/typingFx.js').then((fx) => fx.playError()),
    };
  }
  const playLevel = () => { if (soundOn) import('../../lib/typingFx.js').then((fx) => fx.playLevelUp()); };

  const handleTyping = (next) => {
    const bounded = next.slice(0, targetText.length);
    if (targetText && bounded.length > typingValue.length) {
      const at = bounded.length - 1;
      const matched = bounded[at] === targetText[at];
      playKey(matched);
    }
    setTypingValue(bounded);
  };

  // 打满当前句后自动进下一句（与手机端一致）
  useEffect(() => {
    if (view !== 'shadow' || typingFinished || !targetText) return;
    if (typingValue.length < targetText.length) return;
    playLevel();
    const timer = setTimeout(() => nextSentence(), 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typingValue, view, typingFinished, targetText]);

  const blocks = useMemo(() => {
    const segs = [...new Set(sentences.map((sentence) => Number(sentence.block) || 0))];
    return segs.sort((a, b) => a - b);
  }, [sentences]);

  const typingProgress = Math.round(((typingIndex + (typingFinished ? 1 : 0)) / Math.max(1, sentences.length)) * 100);

  return (
    <div className="t-decks t-write-page">
      <div className="t-decks-head">
        {VIEWS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`m-extra-btn${view === item.id || (item.id === 'sentences' && view === 'sentences') ? ' is-on' : ''}`}
            onClick={() => { setView(item.id === 'sentences' ? 'sentences' : item.id); resetTyping(); }}
          >
            {item.id === 'sentences' ? '逐句练习' : item.id === 'shadow' ? '跟打' : '阅读'}
          </button>
        ))}
        <span className="t-write-title-main" style={{ color: themeColor }}>
          {template?.title || '写作'} · 共 {sentences.length} 句
        </span>
      </div>
      {error ? <div className="m-error">{error}</div> : null}

      {view === 'read' || view === 'sentences' ? (
        <div className="t-write-layout">
          <aside className="t-note-tree">
            <div className="t-decks-tree-title">写作模板</div>
            <div className="t-decks-tree-body">
              {templates.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`t-decks-deckrow${template?.id === item.id ? ' active' : ''}`}
                  onClick={() => { setTemplateId(item.id); resetTyping(); }}
                >
                  <span className="w">{item.title}</span>
                  <span className="n">{writingSentencesOf(item).length}</span>
                </button>
              ))}
            </div>
          </aside>
          <section className="t-write-detail">
            <div className="t-write-levels">
              {LEVELS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`m-extra-btn${level === item.id ? ' is-on' : ''}`}
                  onClick={() => setLevel(item.id)}
                >
                  {item.label}
                </button>
              ))}
              {template?.imported ? <span className="t-chip">导入</span> : null}
            </div>
            <div className="t-write-sentences">
              {blocks.map((blockNo) => (
                <div key={blockNo} className="t-write-block">
                  <div className="t-write-block-head" style={{ borderLeftColor: themeColor }}>
                    {blockRoleOf(template, blockNo)}（{sentences.filter((sentence) => Number(sentence.block) === blockNo).length} 句）
                  </div>
                  {sentences.filter((sentence) => Number(sentence.block) === blockNo).map((sentence, index) => (
                    <div className="t-write-sentence" key={sentence.id || index}>
                      <div className="t-write-sentence-head">
                        <span className="t-write-no">{String(index + 1).padStart(2, '0')}</span>
                        {sentence.functionTag ? <span className="t-chip">{sentence.functionTag}</span> : null}
                      </div>
                      <div className="t-write-en">{renderSentence(sentence)}</div>
                      {view === 'read' && sentence.zh ? <div className="t-write-zh">{sentence.zh}</div> : null}
                      {view === 'read' && Array.isArray(sentence.tips) && sentence.tips.length ? (
                        <div className="t-write-tips">{sentence.tips.join(' ｜ ')}</div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : typingFinished ? (
        <div className="t-quiz-summary">
          <div className="t-quiz-score">
            <b>{sentences.length}</b>
            <span>/{sentences.length}</span>
          </div>
          <div className="t-quiz-meta"><span>本篇跟打完成</span></div>
          <div className="m-hint">错卡已自动进入错词本，答对后自动移出。</div>
          <div className="t-import-actions">
            <button type="button" className="m-btn primary" onClick={resetTyping}>再来一轮</button>
          </div>
        </div>
      ) : typingSentence ? (
        <div className="t-write-typing">
          <div className="t-write-toolbar">
            <span className="t-write-progress-label">跟打进度 {typingIndex + 1}/{sentences.length} 句</span>
            <div className="t-write-progress-bar">
              <span style={{ width: `${typingProgress}%` }} />
            </div>
            <button type="button" className="m-extra-btn" onClick={() => { if (typingIndex > 0) { setTypingIndex(typingIndex - 1); setTypingValue(''); setTypingRevealed(false); } }}>‹ 上一句</button>
            <button type="button" className="m-extra-btn" onClick={nextSentence}>跳过本句</button>
            <button type="button" className="m-extra-btn" onClick={resetTyping}>重新开始</button>
          </div>
          <div className="t-write-display-switch">
            <button type="button" className={`m-extra-btn${zhShown ? ' is-on' : ''}`} onClick={() => setZhShown((v) => !v)}>中文</button>
            <button type="button" className={`m-extra-btn${tipsShown ? ' is-on' : ''}`} onClick={() => setTipsShown((v) => !v)}>点拨</button>
            <button type="button" className={`m-extra-btn${soundOn ? ' is-on' : ''}`} onClick={toggleSound}>音效</button>
          </div>
          <div className="t-write-block-head" style={{ borderLeftColor: themeColor }}>
            {blockRoleOf(template, Number(typingSentence.block) || 0)}
          </div>
          <div className="t-write-sentence">
            <div className="t-write-sentence-head">
              <span className="t-write-no">{String(typingIndex + 1).padStart(2, '0')}</span>
              {typingSentence.functionTag ? <span className="t-chip">{typingSentence.functionTag}</span> : null}
            </div>
            <div className="w-shadow">
              {[...targetText].map((ch, index) => {
                let className = 'w-char';
                if (index < typingValue.length) className += typingValue[index] === ch ? ' ok' : ' bad';
                else if (index === typingValue.length) className += ' current';
                return <span key={index} className={className}>{ch === ' ' ? '␣' : ch}</span>;
              })}
            </div>
            {(zhShown || tipsShown) && (typingSentence.zh || (Array.isArray(typingSentence.tips) && typingSentence.tips.length)) ? (
              <div className="t-write-reveal">
                {zhShown && typingSentence.zh ? <div className="t-write-zh">{typingSentence.zh}</div> : null}
                {tipsShown && Array.isArray(typingSentence.tips) && typingSentence.tips.length ? (
                  <div className="t-write-tips">{typingSentence.tips.join(' ｜ ')}</div>
                ) : null}
              </div>
            ) : null}
          </div>
          <TypingInput
            className="t-import-textarea t-quiz-input"
            autoFocus
            value={typingValue}
            disabled={!targetText}
            allowSpace
            onChange={handleTyping}
            onEnter={nextSentence}
            onEscape={resetTyping}
            placeholder="照着上面的英文输入（Enter 下一句）"
          />
        </div>
      ) : null}
    </div>
  );
}