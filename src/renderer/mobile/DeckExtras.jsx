import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import { expressionUsesWord } from '../pages/paper/collocationSplit.js';

export const DEFAULT_KEYMAP = {
  next: { key: 'Enter', shift: false, ctrl: false, alt: false },
  prev: { key: 'Enter', shift: true, ctrl: false, alt: false },
  clear: { key: 'Escape', shift: false, ctrl: false, alt: false },
};
export const KEY_LABELS = { next: '下一张', prev: '上一张', clear: '清空当前卡' };

export function bindingLabel(binding) {
  if (!binding || !binding.key) return '未设置';
  const parts = [];
  if (binding.ctrl) parts.push('Ctrl');
  if (binding.alt) parts.push('Alt');
  if (binding.shift) parts.push('Shift');
  const key = binding.key === ' ' ? 'Space' : binding.key === 'Escape' ? 'Esc' : binding.key;
  parts.push(key);
  return parts.join(' + ');
}

export function matchBinding(event, binding) {
  if (!binding || !binding.key) return false;
  return event.key === binding.key
    && Boolean(event.shiftKey) === Boolean(binding.shift)
    && Boolean(event.ctrlKey) === Boolean(binding.ctrl)
    && Boolean(event.altKey) === Boolean(binding.alt);
}

/** 卡片详情「更多」面板：长难句拆解 / 记忆树 / 卡片笔记 / 手动改判。
 *  与桌面端 TranslationReview 的四个附加组件同源，数据与判分口径一致。 */

const RATING_LABELS = { 1: '重来', 2: '困难', 3: '良好', 4: '简单' };

function ExtraHead({ title, action, onAction, busy, disabled }) {
  return (
    <div className="m-extra-head">
      <span>{title}</span>
      <button type="button" className="m-extra-btn" onClick={onAction} disabled={busy || disabled}>
        {action}
      </button>
    </div>
  );
}

export function SentenceBreakdown({ cardId, example = '' }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const run = async () => {
    setBusy(true);
    setNote('');
    try {
      const result = await api.breakSentence(cardId, {
        example: String(example || ''),
        force: Boolean(data),
      });
      if (result?.parse) setData(result);
      else setNote('未返回拆解结果');
    } catch (err) {
      setNote(err?.message || '拆解失败');
    } finally {
      setBusy(false);
    }
  };

  const parse = data?.parse;

  return (
    <div className="m-extra">
      <ExtraHead
        title="长难句拆解"
        action={busy ? '拆解中…' : parse ? '重新拆解' : '开始拆解'}
        onAction={run}
        busy={busy}
        disabled={!cardId}
      />
      {note ? <div className="m-extra-note">{note}</div> : null}
      {parse ? (
        <div className="m-sb">
          <div className="m-sb-meta">
            {data.mode === 'ai' ? 'AI 解析' : data.mode === 'cache' ? '缓存' : '规则解析'}
          </div>
          {parse.en ? <p className="m-sb-line">{parse.en}</p> : null}
          {Array.isArray(parse.main) && parse.main.length ? (
            <div className="m-sb-main">
              {parse.main.map((piece, index) => (
                <span className="m-sb-role" key={`${piece.r}-${index}`}>
                  <b>{piece.r}</b>
                  <span>{piece.t}</span>
                </span>
              ))}
            </div>
          ) : null}
          {parse.zh ? <p className="m-sb-zh">{parse.zh}</p> : null}
          {Array.isArray(parse.parts) && parse.parts.length ? (
            <ul className="m-sb-parts">
              {parse.parts.map((piece, index) => (
                <li key={`${piece.r}-${index}`}>
                  <b>{piece.r}</b> {piece.t}
                  {piece.of ? <span className="m-sb-of"> · 修饰 {piece.of}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function RelationTree({ cardId }) {
  const [tree, setTree] = useState(null);
  const [busy, setBusy] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [promoting, setPromoting] = useState('');
  const [note, setNote] = useState('');

  const run = async () => {
    setBusy(true);
    setNote('');
    try {
      const result = await api.relations(cardId);
      setTree(result?.tree || null);
      if (result?.degraded) setNote('候选已收敛到同词库 / 同标签 / 同词族');
    } catch (err) {
      setNote(err?.message || '无法生成记忆树');
    } finally {
      setBusy(false);
    }
  };

  // AI 补充：同根词 / 易混词，写进同一词库并标为拓展词（默认不进复习队列）
  const enrich = async () => {
    setEnriching(true);
    setNote('');
    try {
      const result = await api.enrichRelations(cardId);
      if (result?.tree) setTree(result.tree);
      if (result?.reason === 'no_key') setNote('尚未配置 AI，无法补充');
      else if (result?.reused) setNote('这词的拓展词已经补过了');
      else if (result?.inserted) setNote(`已补 ${result.kin || 0} 个同根词、${result.confusable || 0} 个易混词（拓展词）`);
      else setNote('AI 没有给出可用的补充词');
    } catch (err) {
      setNote(err?.message || '补充失败');
    } finally {
      setEnriching(false);
    }
  };

  const promote = async (item) => {
    if (!item?.cardId) return;
    setPromoting(item.cardId);
    try {
      await api.promoteExtension(item.cardId);
      setNote(`「${item.text}」已加入学习队列`);
    } catch (err) {
      setNote(err?.message || '加入学习失败');
    } finally {
      setPromoting('');
    }
  };

  return (
    <div className="m-extra">
      <ExtraHead
        title="记忆树"
        action={busy ? '生成中…' : tree ? '刷新记忆树' : '打开记忆树'}
        onAction={run}
        busy={busy}
        disabled={!cardId}
      />
      <div className="m-extra-actions">
        <button type="button" className="m-extra-btn" disabled={enriching || !cardId} onClick={enrich}>
          {enriching ? '补充中…' : 'AI 补充同根词 / 易混词'}
        </button>
      </div>
      {note ? <div className="m-extra-note">{note}</div> : null}
      {tree ? (
        <div className="m-tree">
          <div className="m-tree-root">
            <b>{tree.root?.text || ''}</b>
            {tree.root?.hintZh ? <span>{tree.root.hintZh}</span> : null}
          </div>
          {tree.formula?.parts?.length ? (
            <div className="m-tree-formula">
              {tree.formula.parts.map((part) => (
                <span key={part.role} className={`m-tree-part is-${part.role}`}>
                  {part.text}
                  {part.meaning ? <em>{part.meaning}</em> : null}
                </span>
              ))}
              {tree.formula.result ? <span className="m-tree-result">= {tree.formula.result}</span> : null}
            </div>
          ) : null}
          {(tree.branches || []).map((branch) => (
            <div className="m-tree-branch" key={branch.type}>
              <div className="m-tree-label">{branch.label}</div>
              {branch.items.length ? (
                <div className="m-tree-items">
                  {branch.items.map((item) => (
                    <button
                      type="button"
                      className="m-tree-item"
                      key={`${branch.type}-${item.text}`}
                      onClick={() => (item.isExtension ? promote(item) : null)}
                      title={[item.isExtension ? '拓展词：点击加入学习队列' : '', item.note].filter(Boolean).join(' · ')}
                    >
                      {item.text}
                      {item.gloss ? <em>{item.gloss}</em> : null}
                      {item.isExtension ? <i className="m-tree-ext">{promoting === item.cardId ? '加入中…' : '拓展'}</i> : null}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="m-extra-note">暂无{branch.label}</div>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function CardNote({ cardId }) {
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let alive = true;
    api.cardNote(cardId)
      .then((result) => {
        if (!alive) return;
        setNote(result?.note || '');
        setSaved(result?.note || '');
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [cardId]);

  const save = async () => {
    setBusy(true);
    setMessage('');
    try {
      await api.saveCardNote(cardId, note);
      setSaved(note);
      setMessage('已保存');
    } catch (err) {
      setMessage(err?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="m-extra">
      <div className="m-extra-head"><span>我的笔记（不影响默写与判分）</span></div>
      <textarea
        className="m-extra-textarea"
        rows={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder="记下易错点、同义表达或使用场景"
      />
      <div className="m-extra-actions">
        <button type="button" className="m-extra-btn" onClick={save} disabled={busy || note === saved}>
          {busy ? '保存中…' : '保存笔记'}
        </button>
        {message ? <span className="m-extra-note">{message}</span> : null}
      </div>
    </div>
  );
}

export function RatingOverride({ cardId }) {
  const [message, setMessage] = useState('');
  const [overrideId, setOverrideId] = useState('');
  const [busy, setBusy] = useState(false);

  const apply = async (rating) => {
    setBusy(true);
    setMessage('');
    try {
      const result = await api.overrideRating(cardId, rating);
      setOverrideId(result?.overrideId || '');
      setMessage(`已改为${RATING_LABELS[rating]}（24 小时内可撤回，最多 2 次）`);
    } catch (err) {
      setMessage(err?.message || '改判失败');
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    setBusy(true);
    setMessage('');
    try {
      await api.undoRating(cardId, overrideId);
      setOverrideId('');
      setMessage('已撤回，回到自动档');
    } catch (err) {
      setMessage(err?.message || '撤回失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="m-extra">
      <div className="m-extra-head"><span>手动改判</span></div>
      <div className="m-extra-actions">
        {[1, 2, 3, 4].map((rating) => (
          <button
            key={rating}
            type="button"
            className="m-extra-btn"
            disabled={busy || !cardId}
            onClick={() => apply(rating)}
          >
            {RATING_LABELS[rating]}
          </button>
        ))}
        {overrideId ? (
          <button type="button" className="m-extra-btn" disabled={busy} onClick={undo}>撤回改判</button>
        ) : null}
      </div>
      {message ? <div className="m-extra-note">{message}</div> : null}
    </div>
  );
}
export function RecommendPanel({ cardId, card }) {
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [editingId, setEditingId] = useState('');
  const [draft, setDraft] = useState({ en: '', zh: '' });

  const load = async () => {
    try {
      const result = await api.recommends(cardId);
      setItems(result?.items || []);
    } catch (err) {
      setMessage(err?.message || '读取推荐表达失败');
    }
  };

  useEffect(() => {
    if (cardId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId]);

  const generate = async () => {
    setBusy(true);
    setMessage('');
    try {
      const result = await api.generateRecommends(cardId);
      setItems(result?.items || []);
      if (result?.reused) setMessage('已复用近期生成结果');
      else if (result?.reason === 'no_key') setMessage('未配置 AI，仅能读取已有推荐');
      else if (result?.reason) setMessage(`生成未完成：${result.reason}`);
    } catch (err) {
      setMessage(err?.message || '生成推荐表达失败');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (item) => {
    setBusy(true);
    setMessage('');
    try {
      await api.confirmRecommend(cardId, item.id);
      await load();
      setMessage('已确认');
    } catch (err) {
      setMessage(err?.message || '确认失败');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item) => {
    setBusy(true);
    setMessage('');
    try {
      await api.removeRecommend(cardId, item.id);
      await load();
      setMessage('已删除');
    } catch (err) {
      setMessage(err?.message || '删除失败');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (item) => {
    setEditingId(item.id);
    setDraft({ en: item.en || '', zh: item.zh || '' });
  };

  const saveEdit = async () => {
    if (!editingId) return;
    setBusy(true);
    setMessage('');
    try {
      await api.editRecommend(cardId, editingId, draft);
      setEditingId('');
      await load();
      setMessage('已保存');
    } catch (err) {
      setMessage(err?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const word = String(card?.displayEn || card?.focusEn || '').trim();
  // 按「是否用到目标词」拆成「搭配·用法」（含目标词）与「近义·同义」（替换目标词），与桌面端/编辑器同规则
  const collocItems = items.filter((item) => expressionUsesWord(word, item.en));
  const synonymItems = items.filter((item) => !expressionUsesWord(word, item.en));

  const renderItem = (item) => (
    <div className="m-rec-item" key={item.id}>
      {editingId === item.id ? (
        <div className="m-rec-edit">
          <input
            className="m-extra-input"
            value={draft.en}
            onChange={(event) => setDraft({ ...draft, en: event.target.value })}
            placeholder="英文表达"
          />
          <input
            className="m-extra-input"
            value={draft.zh}
            onChange={(event) => setDraft({ ...draft, zh: event.target.value })}
            placeholder="中文注释"
          />
          <div className="m-extra-actions">
            <button type="button" className="m-extra-btn" disabled={busy} onClick={saveEdit}>保存</button>
            <button type="button" className="m-extra-btn" onClick={() => setEditingId('')}>取消</button>
          </div>
        </div>
      ) : (
        <>
          <div className="m-rec-main">
            <span className="m-rec-en">{item.en}</span>
            {item.zh ? <span className="m-rec-zh">{item.zh}</span> : null}
          </div>
          {item.status === 'confirmed' ? <span className="m-rec-badge">已确认</span> : null}
          {item.status !== 'confirmed' ? (
            <button type="button" className="m-extra-btn" disabled={busy} onClick={() => confirm(item)}>确认</button>
          ) : null}
          <button type="button" className="m-extra-btn" disabled={busy} onClick={() => startEdit(item)}>改</button>
          <button type="button" className="m-extra-btn" disabled={busy} onClick={() => remove(item)}>删</button>
        </>
      )}
    </div>
  );

  return (
    <div className="m-extra">
      <ExtraHead
        title="推荐表达"
        action={busy ? '处理中…' : '生成推荐'}
        onAction={generate}
        busy={busy}
        disabled={!cardId}
      />
      {message ? <div className="m-extra-note">{message}</div> : null}
      {collocItems.length ? (
        <>
          <div className="m-rec-grouplabel">搭配 · 用法</div>
          <div className="m-rec-list">{collocItems.map(renderItem)}</div>
        </>
      ) : null}
      {synonymItems.length ? (
        <>
          <div className="m-rec-grouplabel">近义 · 同义</div>
          <div className="m-rec-list">{synonymItems.map(renderItem)}</div>
        </>
      ) : null}
      {!items.length ? <div className="m-extra-note">暂无推荐表达，可点「生成推荐」</div> : null}
    </div>
  );
}
export function KeymapPanel({ onClose, keymap, onChange, onReset, recording, setRecording }) {
  useEffect(() => {
    if (!recording) return;
    const handler = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const binding = {
        key: event.key === ' ' ? 'Space' : event.key,
        shift: Boolean(event.shiftKey),
        ctrl: Boolean(event.ctrlKey),
        alt: Boolean(event.altKey),
      };
      onChange(recording, binding);
      setRecording('');
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [recording, onChange, setRecording]);

  return (
    <div className="m-extra">
      <div className="m-extra-head">
        <span>键位设置</span>
        <button type="button" className="m-extra-btn" onClick={onClose}>关闭</button>
      </div>
      <div className="m-keymap">
        {['next', 'prev', 'clear'].map((key) => (
          <div className="m-keymap-row" key={key}>
            <span className="m-keymap-label">{KEY_LABELS[key]}</span>
            <code className="m-keymap-code">{bindingLabel(keymap[key])}</code>
            <button type="button" className="m-extra-btn" onClick={() => setRecording(key)}>
              {recording === key ? '按下新键…' : '修改'}
            </button>
          </div>
        ))}
      </div>
      <div className="m-extra-actions">
        <button type="button" className="m-extra-btn" onClick={onReset}>恢复默认</button>
      </div>
      <div className="m-extra-note">点击「修改」后按下想要的按键组合。仅对本机生效。</div>
    </div>
  );
}