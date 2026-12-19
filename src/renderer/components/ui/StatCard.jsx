import React from "react";

export default function StatCard({
  label,
  value,
  unit = null,
  hint,
  tone = "default",
  icon = null,
  className = "",
}) {
  return (
    <div className={["ui-stat", tone === "brand" ? "ui-stat--brand" : "", className].filter(Boolean).join(" ")}>
      {label ? (
        <div className="ui-stat-label">
          <span>{label}</span>
          {icon ? <span className="ui-stat-icon" aria-hidden="true">{icon}</span> : null}
        </div>
      ) : null}
      <div className="ui-stat-value">
        <span>{value}</span>
        {unit ? <span className="ui-stat-unit">{unit}</span> : null}
      </div>
      {hint ? <div className="ui-stat-hint">{hint}</div> : null}
    </div>
  );
}