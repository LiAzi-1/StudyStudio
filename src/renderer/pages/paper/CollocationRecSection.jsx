import React, { useCallback, useEffect, useState } from "react";
import { expressionUsesWord } from "./collocationSplit.js";

/**
 * 「搭配 / 近义」区（拆分版）：
 * 把原先挤在一个「搭配 · 近义」区块里的三类表达，按语义拆成两块——
 *   ① 搭配 · 用法：词典短语搭配（含目标词，只读）＋ 用到目标词的推荐表达
 *   ② 近义 · 同义：替换目标词的推荐表达 ＋ 近义答案（accepted_answers，仅记忆参考，不参与小测判分）
 *
 * 归类统一走 collocationSplit.expressionUsesWord：**表达里是否用到目标词**。
 * 用到了 → 搭配/用法；换个词表达同义 → 近义/同义。编辑器、移动端共用同一套判据。
 * - 推荐表达项仍可编辑/确认/删除；短语搭配与近义答案只读
 * - 手动添加 / AI 生成仍只有一处入口，落库后自动按判据归入对应块
 */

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

const norm = (s) => String(s || "").trim().toLowerCase();

export default function CollocationRecSection({ card, dictCollocations = [], recommendations = [], onReload, refreshToken = 0 }) {
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [draftEn, setDraftEn] = useState("");
  const [draftZh, setDraftZh] = useState("");

  const isPaper = card?.source_type === "paper" || card?.sourceType === "paper" || card?.origin === "paper";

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
  }, [load, card?.id, refreshToken]);

  const act = async (run, successText) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      unwrap(await run());
      if (successText) setNotice(successText);
      await load();
      onReload?.();
    } catch (err) {
      setError(err?.message || "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const generate = () => act(() => paperApi().recommendGenerate({ cardId: card.id }), "已生成推荐表达，请确认后使用。");
  const edit = (item) => {
    const en = window.prompt?.("修改英文表达", item.en);
    if (en === null || en === undefined) return;
    const zh = window.prompt?.("修改中文说明（可留空）", item.zh || "");
    if (zh === null || zh === undefined) return;
    act(() => paperApi().recommendEdit({ id: item.id, en, zh }));
  };
  const addDraft = () => {
    if (!draftEn.trim()) return;
    act(() => paperApi().recommendAdd({ cardId: card.id, focusKey: card.focus_en || "", en: draftEn, zh: draftZh }), "已添加。");
    setDraftEn("");
    setDraftZh("");
  };

  const focus = norm(card?.focus_en);
  // 剔除「词根/同根词」与“词根：”占位，避免与中心词重复
  const sameRoot = (en) => {
    const w = norm(en);
    if (!w || /\s/.test(w) || !focus || /\s/.test(focus)) return false;
    let i = 0;
    const n = Math.min(w.length, focus.length);
    while (i < n && w[i] === focus[i]) i += 1;
    return i >= Math.max(4, n - 2) && w !== focus;
  };
  const clean = (list) => (list || []).filter((item) => String(item?.zh || "").trim() !== "词根：" && !sameRoot(item?.en));

  const pending = clean(items.filter((item) => item.status === "pending"));
  const confirmed = clean(items.filter((item) => item.status === "confirmed"));
  const accepted = (card?.accepted_answers || []).map((en) => ({ en, zh: "" })).filter((x) => x.en);
  const dict = clean((dictCollocations || []).map((c) => ({ en: c.en, zh: c.zh })));
  // 无 recommendList 时，回退到卡片自带推荐（内置库）
  const fallback = (!confirmed.length && !pending.length) ? clean(recommendations) : [];

  // 合并去重（按英文小写），顺序：推荐(确认) → 近义 → 搭配 → 推荐(待确认) → 回退
  const seen = new Set();
  const merged = [];
  const pushGroup = (group, kind, editable) => {
    for (const it of group) {
      const k = norm(it.en);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      merged.push({ key: `${kind}-${k}`, en: it.en, zh: it.zh, kind, editable, id: it.id, status: it.status });
    }
  };
  pushGroup(confirmed, "rec", true);
  pushGroup(accepted, "accepted", false);
  pushGroup(dict, "colloc", false);
  pushGroup(pending, "pending", true);
  pushGroup(fallback, "rec", false);

  // —— 按「是否用到目标词」拆成两块 ——
  const word = card?.focus_en || card?.display_en || "";
  const colGroup = []; // 搭配 · 用法
  const synGroup = []; // 近义 · 同义
  for (const item of merged) {
    (expressionUsesWord(word, item.en) ? colGroup : synGroup).push(item);
  }

  const total = merged.length;

  // 考生视角：内置词库单词若既无搭配也无近义，整区不显示，避免空占位噪声；论文卡保留 AI 生成/添加入口。
  if (total === 0 && !isPaper) return null;

  // 单选渲染一个表达 chip（含编辑/确认/删除操作）
  const renderChip = (item) => (
    <span
      key={item.key}
      className={`tw-chip tw-rec${item.kind === "pending" ? " is-pending" : ""}`}
      title={item.kind === "colloc" ? "常见搭配" : item.kind === "accepted" ? "近义替换（记忆参考）" : item.kind === "pending" ? "AI 建议，需确认" : "推荐表达"}
    >
      <span className="tw-rec-en">{item.en}</span>
      {item.zh ? <span className="tw-rec-zh">{item.zh}</span> : null}
      {item.editable && item.status === "pending" ? (
        <button type="button" className="tw-rec-op" onClick={() => act(() => paperApi().recommendConfirm({ id: item.id }), "已确认。")}>确认</button>
      ) : null}
      {item.editable ? (
        <button type="button" className="tw-rec-op" onClick={() => edit(item)} aria-label={`编辑 ${item.en}`}>改</button>
      ) : null}
      {item.editable ? (
        <button type="button" className="tw-rec-op" onClick={() => act(() => paperApi().recommendDelete({ id: item.id }))} aria-label={`删除 ${item.en}`}>×</button>
      ) : null}
    </span>
  );

  const showColloc = isPaper || colGroup.length > 0;
  const showSyn = isPaper || synGroup.length > 0;

  return (
    <>
      {showColloc ? (
        <section className="tw-section tw-row">
          <div className="tw-row-label">
            搭配 · 用法
            <span className="tw-spacer" />
            {isPaper ? (
              <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={generate}>
                {busy ? "处理中…" : "AI 生成"}
              </button>
            ) : null}
          </div>
          <div className="tw-row-body tw-rec-body">
            {!colGroup.length ? <span className="tw-muted">暂无固定搭配</span> : null}
            {colGroup.map(renderChip)}
          </div>
          {isPaper ? (
            <div className="tw-rec-add">
              <input className="tw-input" value={draftEn} onChange={(e) => setDraftEn(e.target.value)} placeholder="手动添加表达（自动归类）" aria-label="手动添加表达" />
              <input className="tw-input" value={draftZh} onChange={(e) => setDraftZh(e.target.value)} placeholder="中文说明（可选）" aria-label="中文说明" />
              <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={addDraft}>添加</button>
            </div>
          ) : null}
        </section>
      ) : null}

      {showSyn ? (
        <section className="tw-section tw-row">
          <div className="tw-row-label">
            近义 · 同义
          </div>
          <div className="tw-row-body tw-rec-body">
            {!synGroup.length ? <span className="tw-muted">暂无可替换的近义表达</span> : null}
            {synGroup.map(renderChip)}
          </div>
          <p className="tw-rec-note">小测为语音听写，只认听到的原词；这些近义表达不参与判分，仅供记忆参考。</p>
        </section>
      ) : null}

      {notice ? <p className="paper-hint" role="status">{notice}</p> : null}
      {error ? <p className="paper-hint" role="alert">{error}</p> : null}
    </>
  );
}
