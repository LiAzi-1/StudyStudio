import React from "react";

export default function Tabs({ items = [], value, onChange, size = "md", className = "", ariaLabel }) {
  return (
    <div
      className={["ui-tabs", `ui-tabs--${size}`, className].filter(Boolean).join(" ")}
      role="tablist"
      aria-label={ariaLabel}
    >
      {items.map((item) => {
        const itemValue = typeof item === "string" ? item : item.value;
        const label = typeof item === "string" ? item : item.label;
        const active = itemValue === value;
        return (
          <button
            key={itemValue}
            type="button"
            role="tab"
            aria-selected={active}
            className={["ui-tab", active ? "is-active" : ""].filter(Boolean).join(" ")}
            onClick={() => onChange?.(itemValue)}
          >
            {item?.icon || null}
            {label}
            {item?.badge != null ? <span className="ui-tag ui-tag--neutral">{item.badge}</span> : null}
          </button>
        );
      })}
    </div>
  );
}