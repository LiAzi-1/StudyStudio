import React from "react";

const LABELS = {
  resolved: "出处",
  unknown: "出处未知（历史数据）",
  paper_deleted: "原卷已删除",
};

export default function ExampleProvenance({
  source = "",
  status = "",
  paperId = "",
  paragraphId = "",
  exampleText = "",
  onJump,
}) {
  if (!source) return null;

  const normalized = status === "unknown" || status === "paper_deleted" ? status : "resolved";
  const canJump = normalized === "resolved" && Boolean(paperId && paragraphId);

  if (!canJump) {
    return (
      <p className="tw-provenance is-disabled" aria-label={`例句出处：${LABELS[normalized] || source}`}>
        <span>出处：</span>
        <span>{normalized === "resolved" ? source : LABELS[normalized]}</span>
      </p>
    );
  }

  return (
    <p className="tw-provenance">
      <span>出处：</span>
      <button
        type="button"
        className="tw-provenance-link"
        role="link"
        aria-label={`例句出处：${source}，可跳转到原文`}
        onClick={() => onJump?.({ paperId, paragraphId, exampleText, source })}
      >
        {source}
      </button>
    </p>
  );
}