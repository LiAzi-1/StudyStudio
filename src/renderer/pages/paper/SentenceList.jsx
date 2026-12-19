import React, { useCallback, useEffect, useState } from "react";
import { repairSpacing } from "../../../shared/paperSpacing.mjs";

const PARSE_LABELS = {
  none: "未解析",
  rule: "规则版",
  ai: "AI",
  ai_confirmed: "已确认",
  failed: "解析失败",
};

const PARSE_CLASS = {
  none: "is-warn",
  rule: "is-warn",
  ai: "is-new",
  ai_confirmed: "is-new",
  failed: "is-warn",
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

export default function SentenceList({ paperId, onOpen, onPractice, refreshToken = 0 }) {
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async (from = 0, append = false) => {
    setError("");
    try {
      const data = unwrap(await paperApi().sentences({ paperId, cursor: from, limit: 20 }));
      setItems((prev) => (append ? [...prev, ...data.items] : data.items));
      setCursor(data.nextCursor || 0);
      setHasMore(Boolean(data.hasMore));
    } catch (err) {
      setError(err?.message || "读取长难句失败");
    }
  }, [paperId]);

  useEffect(() => { load(0, false); }, [load, refreshToken]);

  const parseOne = async (sentence, force) => {
    setBusyId(sentence.id);
    setError("");
    try {
      unwrap(await paperApi().sentenceParse({ sentenceId: sentence.id, force }));
      await load(0, false);
    } catch (err) {
      setError(err?.message || "解析失败，可稍后重试");
    } finally {
      setBusyId("");
    }
  };

  if (error && !items.length) return <div className="paper-side-empty" role="alert">{error}</div>;

  return (
    <div className="paper-sentence-list">
      {!items.length ? (
        <div className="paper-side-empty">还没有勾画长难句。在原文中选中句子后点「长难句」。</div>
      ) : null}
      {items.map((sentence, index) => {
        const parsed = ["rule", "ai", "ai_confirmed"].includes(sentence.parseStatus);
        const label = PARSE_LABELS[sentence.parseStatus] || "未解析";
        const shown = repairSpacing(sentence.text);
        return (
          <div key={sentence.id} className="paper-sentence-item">
            <div className="paper-sentence-head">
              <span className={`tw-chip ${PARSE_CLASS[sentence.parseStatus] || "is-warn"}`}>{label}</span>
              <span className="tw-muted">
                {sentence.practiceStatus === "practiced" ? "已练习" : parsed ? "可练习" : "未就绪"}
              </span>
              <span className="tw-spacer" />
              <span className="tw-muted">引用 {sentence.refCount}</span>
            </div>
            <p className="paper-sentence-text" title={shown}>
              {shown.length > 120 ? `${shown.slice(0, 120)}…` : shown}
            </p>
            <div className="paper-detail-actions">
              <button
                type="button"
                className="tw-btn tw-btn-ghost"
                disabled={busyId === sentence.id}
                onClick={() => parseOne(sentence, parsed)}
              >
                {busyId === sentence.id ? "解析中…" : parsed ? "重新解析" : "解析"}
              </button>
              <button type="button" className="tw-btn tw-btn-ghost" onClick={() => onOpen?.(sentence)}>
                查看解析
              </button>
              <button
                type="button"
                className="tw-btn"
                disabled={!parsed}
                title={parsed ? "" : "先解析这句"}
                onClick={() => onPractice?.(sentence)}
              >
                练这句
              </button>
            </div>
            {!parsed ? <p className="paper-hint">先解析这句，才能进入英译中练习。</p> : null}
            {index === items.length - 1 && hasMore ? (
              <button type="button" className="tw-btn tw-btn-ghost" onClick={() => load(cursor, true)}>加载更多</button>
            ) : null}
          </div>
        );
      })}
      {error && items.length ? <p className="paper-hint" role="alert">{error}</p> : null}
    </div>
  );
}