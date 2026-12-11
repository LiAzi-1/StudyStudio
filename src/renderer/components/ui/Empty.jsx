import React from "react";

export default function Empty({
  icon = null,
  title = "暂无内容",
  description = "",
  action = null,
  size = "md",
  className = "",
}) {
  return (
    <div className={["ui-empty", size === "sm" ? "ui-empty--sm" : "", className].filter(Boolean).join(" ")}>
      {icon ? <div className="ui-empty-icon">{icon}</div> : null}
      <div className="ui-empty-title">{title}</div>
      {description ? <div className="ui-empty-desc">{description}</div> : null}
      {action ? <div className="ui-empty-action">{action}</div> : null}
    </div>
  );
}