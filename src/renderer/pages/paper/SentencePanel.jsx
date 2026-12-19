import React, { useCallback, useEffect, useRef, useState } from "react";
import { repairSpacing } from "../../../shared/paperSpacing.mjs";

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
    .map((piece) => {
      // 解析片段来自原文（可能缺空格），展示文本修过空格：两种写法都找一次
      const needle = [piece.t, repairSpacing(piece.t)].find((candidate) => candidate && text.includes(candidate));
      if (!needle) return null;
      const start = text.indexOf(needle);
      return { start, end: start + needle.length, role: piece.r };
    })
    .filter(Boolean)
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
  const [zhManual, setZhManual] = useState("");
  const [openLayer, setOpenLayer] = useState(1);
  const autoTriedRef = useRef(false);

  const load = useCallback(async (force = false) => {
    if (!sentence?.id) return;
    setLoading(true);
    setError("");
    try {
      const data = unwrap(await paperApi().sentenceParse({ sentenceId: sentence.id, force }));
      setParse(data.parse);
      setSource(data.source || "");
      setDegradeReason(data.degradeReason || "");
      setZhManual(data.zhManual || "");
    } catch (err) {
      setError(err?.message || "解析失败，可稍后重试");
    } finally {
      setLoading(false);
    }
  }, [sentence?.id]);

  useEffect(() => {
    setParse(null);
    setZhManual(sentence?.zhManual || "");
    setOpenLayer(1);
    autoTriedRef.current = false;
    load(false);
  }, [sentence?.id, load]);

  // 中文译文：优先人工译文（zh_manual，长难句板块可改），否则 AI 译文
  const zhText = (zhManual || "").trim() || (parse?.zh || "").trim();

  // 若既没有人工译文也没有 AI 译文，自动触发一次 AI 翻译（结果会被后端持久化，板块可继续编辑）
  useEffect(() => {
    if (loading || !parse || autoTriedRef.current) return;
    if ((zhManual || "").trim() || (parse?.zh || "").trim()) return;
    autoTriedRef.current = true;
    load(true);
  }, [parse, loading, zhManual, load]);

  if (!sentence) return null;

  const sourceLabel = source === "ai"
    ? "AI 解析"
    : `规则版（${degradeReason === "too_long" ? "句子较长" : degradeReason === "disabled" ? "已关闭 AI" : degradeReason === "quota" ? "额度已用完" : "未配置 AI / AI 暂不可用"}）`;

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
        <p className="paper-sentence-source">{parse ? buildSegments(repairSpacing(sentence.text), parse.main || []) : repairSpacing(sentence.text)}</p>
        {zhText ? (
          <p className="paper-sentence-zh paper-sentence-zh-lead" title="自动翻译，可在「长难句」板块修改">{zhText}</p>
        ) : (!loading ? (
          <p className="paper-hint">{error ? "" : "中文暂未生成（可能未配置 AI），可在「长难句」板块补充。"}</p>
        ) : null)}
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

            <div className="paper-detail-actions">
              <button type="button" className="tw-btn tw-btn-ghost" disabled={loading} onClick={() => load(true)}>
                重新解析
              </button>
            </div>
          </>
        ) : null}

        <p className="paper-hint">解析只作结构参考，不进入判分。中文为自动翻译，可在「长难句」板块修改。</p>
      </div>
    </aside>
  );
}
