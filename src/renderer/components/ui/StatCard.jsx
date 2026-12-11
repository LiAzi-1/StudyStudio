import React from "react";

export default function StatCard({
  label,
  value,
  hint,
  tone = "default",
  icon = null,
  className = "",
}) {
  return (
    <div className={["ui-stat", tone === "brand" ? "ui-stat--brand" : "", className].filter(Boolean).join(" ")}>
      {label ? (
        <div className="ui-stat-label">
          {icon ? <span aria-hidden="true">{icon}</span> : null}
          {label}
        </div>
      ) : null}
      <div className="ui-stat-value">{value}</div>
      {hint ? <div className="ui-stat-hint">{hint}</div> : null}
    </div>
  );
}