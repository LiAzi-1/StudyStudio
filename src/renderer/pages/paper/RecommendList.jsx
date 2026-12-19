import React, { useCallback, useEffect, useState } from "react";

function unwrap(response) {
  if (!response) throw new Error("试卷接口无响应");
  if (response.ok === false) {
    const error = new Error(response.message || response.code || "操作失败");
    error.code = response.code;
    throw error;
  }
  return response.data ?? response;
}

function paperApi() {
  return window.openexam?.translationReview?.paper;
}

export default function RecommendList({ card, fallback = [], onChanged }) {
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [draftEn, setDraftEn] = useState("");
  const [draftZh, setDraftZh] = useState("");

  const isPaper = card?.source_type === "paper" || card?.origin === "paper";

  const load = useCallback(async () => {
    if (!card?.id) return;
    try {
      const data = unwrap(await paperApi().recommendList({ cardId: card.id, focusKey: card.focus_en || "" }));
      setItems(data.items || []);
    } catch {
      setItems([]);
    }
  }, [card?.id, card?.focus_en]);

  useEffect(() => {
    setNotice("");
    setError("");
    setDraftEn("");
    setDraftZh("");
    load();
  }, [load, card?.id]);

  const act = async (run, successText) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      unwrap(await run());
      if (successText) setNotice(successText);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err?.message || "推荐表达操作失败");
    } finally {
      setBusy(false);
    }
  };

  const generate = () => act(
    () => paperApi().recommendGenerate({ cardId: card.id }),
    "已生成推荐表达，请确认后使用。",
  );

  const edit = (item) => {
    const en = window.prompt?.("修改英文表达", item.en);
    if (en === null || en === undefined) return;
    const zh = window.prompt?.("修改中文说明（可留空）", item.zh || "");
    if (zh === null || zh === undefined) return;
    act(() => paperApi().recommendEdit({ id: item.id, en, zh }));
  };

  const addDraft = () => {
    if (!draftEn.trim()) return;
    act(() => paperApi().recommendAdd({ cardId: card.id, focusKey: card.focus_en || "", en: draftEn, zh: draftZh }), "已添加推荐表达。");
  };

  const focus = String(card?.focus_en || "").trim().toLowerCase();
  // 推荐表达＝短语/近义替换：剔除「词根/同根词」（与中心词同词干）以及“词根：”这类占位
  const sameRoot = (en) => {
    const w = String(en || "").trim().toLowerCase();
    if (!w || /\s/.test(w) || !focus || /\s/.test(focus)) return false;
    let i = 0;
    const n = Math.min(w.length, focus.length);
    while (i < n && w[i] === focus[i]) i += 1;
    return i >= Math.max(4, n - 2) && w !== focus;
  };
  const cleanRec = (list) => (list || []).filter((item) => String(item?.zh || "").trim() !== "词根：" && !sameRoot(item?.en));
  const pending = cleanRec(items.filter((item) => item.status === "pending"));
  const confirmed = cleanRec(items.filter((item) => item.status === "confirmed"));
  const cleanFallback = cleanRec(fallback);
  const visible = (confirmed.length || pending.length) ? [...confirmed, ...pending] : cleanFallback;

  return (
    <section className="tw-section tw-row">
      <div className="tw-row-label">
        推荐表达
        <span className="tw-spacer" />
        {isPaper ? (
          <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={generate}>
            {busy ? "处理中…" : "AI 生成"}
          </button>
        ) : null}
      </div>
      <div className="tw-row-body tw-rec-body">
        {!visible.length ? <span className="tw-muted">暂无推荐表达</span> : null}
        {confirmed.map((item) => (
          <span key={item.id} className="tw-chip is-rec tw-rec">
            <span className="tw-rec-en">{item.en}</span>
            {item.zh ? <span className="tw-rec-zh">{item.zh}</span> : null}
            <button type="button" className="tw-rec-op" onClick={() => edit(item)} aria-label={`编辑 ${item.en}`}>改</button>
            <button type="button" className="tw-rec-op" onClick={() => act(() => paperApi().recommendDelete({ id: item.id }))} aria-label={`删除 ${item.en}`}>×</button>
          </span>
        ))}
        {pending.map((item) => (
          <span key={item.id} className="tw-chip is-rec is-pending tw-rec" title="AI 建议，需确认">
            <span className="tw-rec-en">{item.en}</span>
            {item.zh ? <span className="tw-rec-zh">{item.zh}</span> : null}
            <button type="button" className="tw-rec-op" onClick={() => act(() => paperApi().recommendConfirm({ id: item.id }), "已确认推荐表达。")}>确认</button>
            <button type="button" className="tw-rec-op" onClick={() => edit(item)}>改</button>
            <button type="button" className="tw-rec-op" onClick={() => act(() => paperApi().recommendDelete({ id: item.id }))}>×</button>
          </span>
        ))}
        {!(confirmed.length || pending.length) && cleanFallback.length ? (
          cleanFallback.map((item, index) => (
            <span key={`legacy-${index}`} className="tw-chip is-rec tw-rec">
              <span className="tw-rec-en">{item.en}</span>
              {item.zh ? <span className="tw-rec-zh">{item.zh}</span> : null}
            </span>
          ))
        ) : null}
      </div>
      {isPaper ? (
        <div className="tw-rec-add">
          <input className="tw-input" value={draftEn} onChange={(event) => setDraftEn(event.target.value)} placeholder="手动添加表达" aria-label="手动添加表达" />
          <input className="tw-input" value={draftZh} onChange={(event) => setDraftZh(event.target.value)} placeholder="中文说明（可选）" aria-label="中文说明" />
          <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={addDraft}>添加</button>
        </div>
      ) : null}
      {notice ? <p className="paper-hint" role="status">{notice}</p> : null}
      {error ? <p className="paper-hint" role="alert">{error}</p> : null}
    </section>
  );
}