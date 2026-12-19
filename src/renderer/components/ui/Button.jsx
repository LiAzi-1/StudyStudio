import React from "react";

const VARIANTS = {
  primary: "ui-btn--primary",
  secondary: "ui-btn--secondary",
  ghost: "ui-btn--ghost",
  danger: "ui-btn--danger",
  success: "ui-btn--success",
  warning: "ui-btn--warning",
  outline: "ui-btn--outline",
  "success-outline": "ui-btn--success-outline",
  "warning-outline": "ui-btn--warning-outline",
  "danger-outline": "ui-btn--danger-outline",
};

const SIZES = {
  sm: "ui-btn--sm",
  md: "ui-btn--md",
  lg: "ui-btn--lg",
};

export default function Button({
  variant = "secondary",
  size = "md",
  iconOnly = false,
  loading = false,
  block = false,
  className = "",
  type = "button",
  disabled = false,
  children,
  ...rest
}) {
  const classes = [
    "ui-btn",
    VARIANTS[variant] || VARIANTS.secondary,
    SIZES[size] || SIZES.md,
    iconOnly ? "ui-btn--icon" : "",
    block ? "ui-btn--block" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <button
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-label={iconOnly && !rest["aria-label"] ? "按钮" : rest["aria-label"]}
      {...rest}
    >
      {loading ? <span className="ui-btn-spinner" aria-hidden="true" /> : null}
      <span className="ui-btn-label">{children}</span>
    </button>
  );
}