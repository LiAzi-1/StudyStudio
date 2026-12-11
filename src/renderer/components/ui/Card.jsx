import React from "react";

const PADDINGS = {
  none: "ui-card--none",
  sm: "ui-card--sm",
  md: "ui-card--md",
  lg: "ui-card--lg",
};

const TONES = {
  default: "",
  muted: "ui-card--muted",
  brand: "ui-card--brand",
};

export default function Card({
  as: Tag = "div",
  padding = "md",
  tone = "default",
  interactive = false,
  className = "",
  children,
  ...rest
}) {
  const classes = [
    "ui-card",
    PADDINGS[padding] || PADDINGS.md,
    TONES[tone] || "",
    interactive ? "ui-card--interactive" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <Tag className={classes} {...rest}>
      {children}
    </Tag>
  );
}