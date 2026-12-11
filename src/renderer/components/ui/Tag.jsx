import React from "react";

const TONES = {
  neutral: "ui-tag--neutral",
  brand: "ui-tag--brand",
  success: "ui-tag--success",
  warning: "ui-tag--warning",
  danger: "ui-tag--danger",
  info: "ui-tag--info",
};

export default function Tag({ tone = "neutral", className = "", children, ...rest }) {
  return (
    <span className={["ui-tag", TONES[tone] || TONES.neutral, className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </span>
  );
}