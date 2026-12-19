import React, { useState } from "react";
import ExampleProvenance from "./ExampleProvenance.jsx";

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

// 词典例句清洗（与卡片例句区一致）：修多余空格、标点前空格、被拆开的词、首字母大写
function cleanDictSentence(text) {
  let s = String(text || "").replace(/\s+/g, " ").trim();
  s = s.replace(/\b([a-z]{2,})\s(ing|ed|es|ly|er|est|ions?|ations?|ments?|ness|ful|ous)\b/gi, (m, a, b) => ((a + b).length <= 14 ? a + b : m));
  s = s.replace(/\s+([.,;:!?%’'"])/g, "$1");
  if (s) s = s[0].toUpperCase() + s.slice(1);
  return s;
}

export default function ExampleList({ cardId, onJump }) {
  const [items, setItems] = useState(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    if (items) {
      setItems(null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const data = unwrap(await paperApi().exampleList({ cardId, limit: 20 }));
      setItems(data.items || []);
      setTotal(data.total || 0);
    } catch (err) {
      setError(err?.message || "读取例句失败");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="tw-example-more">
      <button type="button" className="tw-btn tw-btn-ghost" disabled={loading} onClick={load}>
        {loading ? "读取中…" : items ? "收起更多例句" : "更多例句"}
      </button>
      {error ? <p className="paper-hint" role="alert">{error}</p> : null}
      {items ? (
        <div className="tw-example-list">
          {!items.length ? <span className="tw-muted">暂无更多例句</span> : null}
          {items.map((item) => (
            <div key={item.id} className="tw-example-item">
              <p className="tw-sentence-en">{cleanDictSentence(item.text)}</p>
              <ExampleProvenance
                source={item.sourceLabel}
                status={item.provenanceStatus}
                paperId={item.paperId}
                paragraphId={item.paragraphId}
                exampleText={item.text}
                onJump={onJump}
              />
            </div>
          ))}
          {total > items.length + 1 ? <p className="paper-hint">共 {total} 条，当前展示前 {items.length + 1} 条。</p> : null}
        </div>
      ) : null}
    </div>
  );
}