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

function roleTone(role) {
  const value = String(role || "");
  if (/主语/.test(value)) return "subject";
  if (/谓语|动词/.test(value)) return "verb";
  if (/宾语/.test(value)) return "object";
  if (/表语/.test(value)) return "predicate";
  if (/定语/.test(value)) return "attributive";
  if (/状语/.test(value)) return "adverbial";
  if (/从句/.test(value)) return "clause";
  if (/插入/.test(value)) return "parenthesis";
  return "default";
}

function buildSegments(text, pieces) {
  const ranges = pieces
    .map((piece) => ({ start: text.indexOf(piece.t), end: text.indexOf(piece.t) + piece.t.length, role: piece.r }))
    .filter((range) => range.start >= 0)
    .sort((a, b) => a.start - b.start);
  const nodes = [];
  let position = 0;
  for (const range of ranges) {
    if (range.start < position) continue;
    if (range.start > position) nodes.push(text.slice(position, range.start));
    nodes.push(
      <span key={`${range.start}-${range.end}`} className={`paper-block-hl is-${roleTone(range.role)}`}>
        {text.slice(range.start, range.end)}
      </span>,
    );
    position = range.end;
  }
  if (position < text.length) nodes.push(text.slice(position));
  return nodes;
}

export default function SentencePanel({ sentence, onClose, embedded = false }) {
  const [parse, setParse] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [source, setSource] = useState("");
  const [degradeReason, setDegradeReason] = useState("");
  const [zhDraft, setZhDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [openLayer, setOpenLayer] = useState(1);

  const load = useCallback(async (force = false) => {
    if (!sentence?.id) return;
    setLoading(true);
    setError("");
    try {
      const data = unwrap(await paperApi().sentenceParse({ sentenceId: sentence.id, force }));
      setParse(data.parse);
      setSource(data.source || "");
      setDegradeReason(data.degradeReason || "");
    } catch (err) {
      setError(err?.message || "解析失败，可稍后重试");
    } finally {
      setLoading(false);
    }
  }, [sentence?.id]);

  useEffect(() => {
    setParse(null);
    setZhDraft(sentence?.zhManual || "");
    setOpenLayer(1);
    load(false);
  }, [sentence?.id, load]);

  const saveZh = async () => {
    setSaving(true);
    setError("");
    try {
      unwrap(await paperApi().sentenceZhSave({ sentenceId: sentence.id, zh: zhDraft }));
    } catch (err) {
      setError(err?.message || "保存译文失败");
    } finally {
      setSaving(false);
    }
  };

  if (!sentence) return null;

  const sourceLabel = source === "ai"
    ? "AI 解析"
    : `规则版（${degradeReason === "too_long" ? "句子较长" : degradeReason === "disabled" ? "已关闭 AI" : degradeReason === "quota" ? "额度已用完" : "未配置 AI / AI 暂不可用"}）`;
  const pieces = parse ? [...(parse.main || []), ...(parse.parts || [])] : [];

  return (
    <aside className={embedded ? "paper-sentence-embedded" : "tr-drawer"} role="dialog" aria-label="长难句解析">
      {!embedded ? (
        <div className="tr-drawer-head">
          <strong>长难句解析</strong>
          <span className={`tw-chip ${source === "ai" ? "is-new" : "is-warn"}`}>{loading ? "解析中…" : sourceLabel}</span>
          <span className="tw-spacer" />
          <button type="button" className="tw-btn" onClick={onClose}>关闭</button>
        </div>
      ) : null}
      <div className={embedded ? "paper-sentence-panel" : "tr-drawer-body paper-sentence-panel"}>
        <p className="paper-sentence-source">{parse ? buildSegments(sentence.text, parse.main || []) : sentence.text}</p>
        {error ? <p className="paper-hint" role="alert">{error}</p> : null}
        {loading ? <div className="paper-loading">解析中…</div> : null}

        {parse ? (
          <>
            <section>
              <button
                type="button"
                className="paper-fold-btn"
                aria-expanded={openLayer === 1}
                onClick={() => setOpenLayer(openLayer === 1 ? 0 : 1)}
              >
                ① 分块与颜色
              </button>
              {openLayer === 1 ? (
                <div className="paper-block-list">
                  {(parse.main || []).map((piece, index) => (
                    <div key={`m-${index}`} className="paper-block-row-item">
                      <span className={`paper-role is-${roleTone(piece.r)}`}>{piece.r}</span>
                      <span>{piece.t}</span>
                    </div>
                  ))}
                  {(parse.parts || []).map((piece, index) => (
                    <div key={`p-${index}`} className="paper-block-row-item">
                      <span className={`paper-role is-${roleTone(piece.r)}`}>{piece.r}</span>
                      <span>{piece.t}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>

            <section>
              <button
                type="button"
                className="paper-fold-btn"
                aria-expanded={openLayer === 2}
                onClick={() => setOpenLayer(openLayer === 2 ? 0 : 2)}
              >
                ② 块角色与修饰
              </button>
              {openLayer === 2 ? (
                <div className="paper-block-list">
                  {(parse.parts || []).map((piece, index) => (
                    <div key={`r-${index}`} className="paper-block-row-item">
                      <span className={`paper-role is-${roleTone(piece.r)}`}>{piece.r}</span>
                      <span>{piece.of ? `修饰「${piece.of}」` : ""}{piece.note ? ` · ${piece.note}` : ""}</span>
                    </div>
                  ))}
                  {(parse.points || []).map((point, index) => (
                    <p key={`t-${index}`} className="paper-hint">{point}</p>
                  ))}
                </div>
              ) : null}
            </section>

            <section>
              <button
                type="button"
                className="paper-fold-btn"
                aria-expanded={openLayer === 3}
                onClick={() => setOpenLayer(openLayer === 3 ? 0 : 3)}
              >
                ③ 整句中文
              </button>
              {openLayer === 3 ? (
                parse.zh
                  ? <p className="paper-sentence-zh">{parse.zh}</p>
                  : <p className="paper-hint">中文需 AI 生成，可先自己补一句译文。</p>
              ) : null}
            </section>

            <div className="paper-detail-actions">
              <button type="button" className="tw-btn tw-btn-ghost" disabled={loading} onClick={() => load(true)}>
                重新解析
              </button>
            </div>
          </>
        ) : null}

        <div className="paper-side-sec">
          <h3 className="paper-side-title">我的译文 <span>保存后作为练习参考</span></h3>
          <textarea
            className="tw-input"
            rows={3}
            maxLength={400}
            value={zhDraft}
            onChange={(event) => setZhDraft(event.target.value)}
            placeholder="写下整句中文（≤400 字）"
            aria-label="我的译文"
          />
          <div className="paper-detail-actions" style={{ marginTop: 8 }}>
            <button type="button" className="tw-btn tw-btn-primary" disabled={saving} onClick={saveZh}>
              {saving ? "保存中…" : "保存译文"}
            </button>
          </div>
        </div>
        <p className="paper-hint">解析只作结构参考，不进入判分。</p>
      </div>
    </aside>
  );
}