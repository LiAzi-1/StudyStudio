import React, { useEffect, useRef, useState } from "react";
import { repairSpacing } from "../../../shared/paperSpacing.mjs";

const CATEGORY_META = {
  new: { label: "生词", className: "" },
  rare: { label: "熟词僻义", className: "is-rare" },
  writing: { label: "写作词汇", className: "is-writing" },
  read: { label: "阅读标记", className: "is-read" },
};

const SOURCE_LABELS = {
  dictionaryapi: "DictionaryAPI",
  cambridge: "剑桥",
  youdao: "有道",
};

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

function firstLine(value) {
  return String(value || "").split("\n")[0].trim();
}

export default function MarkDetail({ mark, onSaved, onRemoved, onOpenSentence, onChanged }) {
  const [info, setInfo] = useState(null);
  const [meaning, setMeaning] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [enrich, setEnrich] = useState(null);
  const [enriching, setEnriching] = useState(false);
  const [enrichError, setEnrichError] = useState("");
  const [recommendItems, setRecommendItems] = useState([]);
  const [recommending, setRecommending] = useState(false);
  const [recommendError, setRecommendError] = useState("");
  const inputRef = useRef(null);

  useEffect(() => {
    setInfo(null);
    setMeaning("");
    setMessage("");
    setError("");
    setEnrich(null);
    setEnriching(false);
    setEnrichError("");
    setRecommendItems([]);
    setRecommending(false);
    setRecommendError("");
    if (!mark?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const data = unwrap(await paperApi().markInfo({ markId: mark.id }));
        if (cancelled) return;
        setInfo(data);
        const cardMeaning = data.card?.hintZh || firstLine(data.glossary?.translation);
        if (cardMeaning) setMeaning(cardMeaning);
      } catch {
        /* 词典/卡片信息读取失败时仍允许手动加入 */
      }
    })();
    return () => { cancelled = true; };
  }, [mark?.id]);

  if (!mark) {
    return <div className="paper-side-empty">点击原文中的标记查看详情。</div>;
  }

  const meta = CATEGORY_META[mark.category] || CATEGORY_META.new;
  const isRead = mark.category === "read";
  const card = info?.card || null;
  const linked = Boolean(mark.cardId || card);
  const status = linked ? "已入库" : "仅标记";
  const examples = (info?.examples || []).slice(0, 3);
  const recommendations = (info?.recommendations || []).slice(0, 6);
  const roots = info?.roots || [];
  const fallbackExample = card?.exampleEn || "";

  const runEnrich = async () => {
    if (enriching) return;
    setEnriching(true);
    setEnrichError("");
    try {
      const data = unwrap(await paperApi().wordEnrich({ word: mark.text, context: mark.text }));
      setEnrich(data);
      setMeaning((prev) => prev.trim() || data.translation || data.meanings?.[0]?.zh || prev);
    } catch (err) {
      setEnrichError(err?.message || "联网查询失败，可稍后重试");
    } finally {
      setEnriching(false);
    }
  };

  const save = async (event) => {
    event.preventDefault();
    if (!meaning.trim()) {
      setError("请先填写中文释义再加入词库");
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = unwrap(await paperApi().markAddToDeck({
        markId: mark.id,
        hintZh: meaning,
        category: mark.category,
      }));
      setMessage(data.alreadyLinked || data.duplicate
        ? "该标记已入库，卡片与例句未重复创建。"
        : `已加入文件夹「${data.deck?.name || "阅读"}」。`);
      onSaved?.(data);
    } catch (err) {
      setError(err?.message || "加入词库失败，勾画仍保留，可重试");
    } finally {
      setBusy(false);
    }
  };

  const runRecommend = async () => {
    if (!card?.id || recommending) return;
    setRecommending(true);
    setRecommendError("");
    try {
      const data = unwrap(await paperApi().recommendGenerate({ cardId: card.id }));
      const items = data.items || [];
      setRecommendItems(items);
      if (!items.length) setRecommendError("暂时没有生成到推荐表达，可稍后再试");
    } catch (err) {
      setRecommendError(err?.message || "生成推荐表达失败");
    } finally {
      setRecommending(false);
    }
  };

  const remove = async () => {
    const prompt = isRead
      ? `删除阅读标记「${repairSpacing(mark.text)}」？`
      : `删除「${repairSpacing(mark.text)}」的标记？卡片与例句会保留。`;
    if (!window.confirm?.(prompt)) return;
    setBusy(true);
    setError("");
    try {
      unwrap(await paperApi().markRemove({ markId: mark.id }));
      onRemoved?.(mark);
    } catch (err) {
      setError(err?.message || "删除标记失败");
    } finally {
      setBusy(false);
    }
  };

  // 详情面板内切换分类：与右键菜单同一套逻辑，改完通知父级刷新高亮
  const changeCategory = async (next) => {
    if (busy || !next || next === mark.category) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      unwrap(await paperApi().markUpdateCategory({ markId: mark.id, category: next }));
      setMessage(`已改为「${(CATEGORY_META[next] || {}).label || next}」。`);
      onChanged?.(next);
    } catch (err) {
      setError(err?.message || "修改分类失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="paper-mark-detail">
      <span className={`paper-detail-word ${meta.className}`}>{repairSpacing(mark.text)}</span>
      {enrich?.phoneticDisplay ? (
        <div className="paper-detail-phonetic">{enrich.phoneticDisplay}</div>
      ) : info?.glossary?.phonetic ? (
        <div className="paper-detail-phonetic">/{info.glossary.phonetic}/</div>
      ) : null}
      <div className="paper-detail-meta">
        分类：{meta.label}
        <span className={`paper-mark-row ${meta.className}`} aria-hidden="true" style={{ display: "inline" }}>
          <i />
        </span>
        <span className="tw-spacer" />
        状态：{status}
      </div>

      {mark.markKind !== "sentence" ? (
        <div className="paper-detail-cats" role="group" aria-label="切换标记分类">
          {["new", "rare", "writing", "read"].map((key) => (
            <button
              key={key}
              type="button"
              className={`paper-detail-cat-btn${mark.category === key ? " is-on" : ""}`}
              disabled={busy || mark.category === key}
              onClick={() => changeCategory(key)}
              title={`改为${CATEGORY_META[key].label}`}
            >
              {CATEGORY_META[key].label}
            </button>
          ))}
        </div>
      ) : null}

      <section className="paper-float-section">
        <h4>释义</h4>
        <p className="paper-float-meaning">
          {card?.hintZh || enrich?.translation || firstLine(info?.glossary?.translation) || "—"}
        </p>
        <div className="paper-detail-actions" style={{ marginTop: 8 }}>
          <button type="button" className="tw-btn tw-btn-ghost" disabled={enriching} onClick={runEnrich}>
            {enriching ? "联网查询中…" : enrich ? "重新联网查询" : "联网释义"}
          </button>
          <button
            type="button"
            className="tw-btn tw-btn-ghost"
            onClick={() => window.openexam?.app?.openExternal?.(
              `https://www.etymonline.com/word/${encodeURIComponent(String(mark.text || "").trim())}`,
            )}
          >
            查词源
          </button>
          {enrich?.sources?.length ? (
            <span className="tw-muted">
              来源：{enrich.sources.map((item) => SOURCE_LABELS[item] || item).join(" / ")}
            </span>
          ) : null}
        </div>
        {enrich?.degraded ? (
          <p className="paper-hint">
            {enrich.degraded === "no_ai"
              ? "未配置 AI，已返回在线抓取结果（英文释义可能未翻译）"
              : "网络或 AI 不可用，仅显示本地词典结果"}
          </p>
        ) : null}
        {enrichError ? <p className="paper-hint" role="alert">{enrichError}</p> : null}
        {enrich?.meanings?.length > 1 ? (
          <div style={{ marginTop: 8 }}>
            {enrich.meanings.map((item, index) => (
              <div key={`${item.zh}-${index}`} className="paper-float-example">
                <p>{item.pos ? `${item.pos} ` : ""}{item.zh}</p>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      {roots.length || enrich?.roots?.length ? (
        <section className="paper-float-section">
          <h4>词根词缀 <span>常见拆解，仅供参考</span></h4>
          <div className="paper-root-list">
            {(roots.length ? roots : enrich.roots).map((part, index) => (
              <span key={`${part.text}-${index}`} className={`paper-root is-${part.type}`}>
                <b>{part.text}</b>
                <em>{part.type === "prefix" ? "前缀" : part.type === "suffix" ? "后缀" : "词根"}</em>
                <span>{part.meaning}</span>
              </span>
            ))}
          </div>
        </section>
      ) : null}

      {(examples.length || fallbackExample || enrich?.examples?.length) ? (
        <section className="paper-float-section">
          <h4>例句</h4>
          {examples.length ? examples.map((item, index) => (
            <div key={`${item.text}-${index}`} className="paper-float-example">
              <p>{item.text}</p>
              {item.sourceLabel ? <span>{item.sourceLabel}</span> : null}
            </div>
          )) : enrich?.examples?.length ? enrich.examples.map((item, index) => (
            <div key={`enrich-${item.en}-${index}`} className="paper-float-example">
              <p>{item.en}</p>
              {item.zh ? <span>{item.zh}</span> : null}
              {SOURCE_LABELS[item.source] ? <span>{SOURCE_LABELS[item.source]}</span> : null}
            </div>
          )) : <div className="paper-float-example"><p>{fallbackExample}</p></div>}
        </section>
      ) : null}

      {card ? (
        <section className="paper-float-section">
          <h4>推荐表达</h4>
          {(recommendItems.length ? recommendItems : recommendations).length ? (
            <div className="paper-rec-list">
              {(recommendItems.length ? recommendItems : recommendations).map((item, index) => (
                <span key={`${item.en}-${index}`} className={`paper-rec ${item.status === "pending" ? "is-pending" : ""}`}>
                  <b>{item.en}</b>
                  {item.zh ? <em>{item.zh}</em> : null}
                </span>
              ))}
            </div>
          ) : (
            <p className="paper-hint">还没有推荐表达，点下方按钮用 AI 生成。</p>
          )}
          <div className="paper-detail-actions" style={{ marginTop: 8 }}>
            <button type="button" className="tw-btn tw-btn-ghost" disabled={recommending} onClick={runRecommend}>
              {recommending ? "生成中…" : "AI 生成推荐表达"}
            </button>
          </div>
          {recommendError ? <p className="paper-hint" role="alert">{recommendError}</p> : null}
        </section>
      ) : null}

      {card?.sourceRef || info?.mark?.createdAt ? (
        <section className="paper-float-section paper-float-source">
          <h4>来源</h4>
          <p>{card?.sourceRef || "出处未知"}</p>
          <span>标记时间：{new Date(info?.mark?.createdAt || mark.createdAt || Date.now()).toLocaleString()}</span>
        </section>
      ) : null}

      {mark.markKind === "sentence" ? (
        <div className="paper-detail-actions">
          <span className="tw-chip">长难句</span>
          <button
            type="button"
            className="tw-btn tw-btn-primary"
            onClick={() => onOpenSentence?.({ id: mark.sentenceId, text: mark.text })}
          >
            查看解析
          </button>
        </div>
      ) : null}

      {isRead ? (
        <div className="paper-detail-actions" style={{ marginTop: 8 }}>
          <span className="tw-muted">阅读标记仅用于阅读练习，不记入词库</span>
          <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={remove}>
            删除标记
          </button>
        </div>
      ) : !linked ? (
        <form onSubmit={save}>
          <input
            ref={inputRef}
            className="tw-input"
            value={meaning}
            onChange={(event) => setMeaning(event.target.value)}
            placeholder="中文释义（必填）"
            aria-label="中文释义"
            disabled={busy}
          />
          <div className="paper-detail-actions" style={{ marginTop: 8 }}>
            <button type="submit" className="tw-btn tw-btn-primary" disabled={busy}>
              {busy ? "处理中…" : "加入词库"}
            </button>
            <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={remove}>
              删除标记
            </button>
          </div>
        </form>
      ) : (
        <div className="paper-detail-actions" style={{ marginTop: 8 }}>
          <span className="tw-muted">已加入词库，可在观看 / 小测中复习</span>
          <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={remove}>
            删除标记
          </button>
        </div>
      )}
      {message ? <p className="paper-hint" role="status">{message}</p> : null}
      {error ? <p className="paper-hint" role="alert">{error}</p> : null}
    </div>
  );
}