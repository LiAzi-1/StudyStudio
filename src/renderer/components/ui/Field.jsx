import React from "react";

const withInvalid = (base, invalid, className) =>
  [base, invalid ? "is-invalid" : "", className].filter(Boolean).join(" ");

export function Field({ label, hint, error, required = false, htmlFor, className = "", children }) {
  return (
    <div className={["ui-field", className].filter(Boolean).join(" ")}>
      {label ? (
        <label className="ui-field-label" htmlFor={htmlFor}>
          {label}
          {required ? <span className="ui-field-required">*</span> : null}
        </label>
      ) : null}
      {children}
      {error ? <span className="ui-field-error">{error}</span> : hint ? <span className="ui-field-hint">{hint}</span> : null}
    </div>
  );
}

export function Input({ invalid = false, className = "", ...rest }) {
  return <input className={withInvalid("ui-input", invalid, className)} {...rest} />;
}

export function Select({ invalid = false, className = "", children, ...rest }) {
  return (
    <select className={withInvalid("ui-select", invalid, className)} {...rest}>
      {children}
    </select>
  );
}

export function Textarea({ invalid = false, className = "", ...rest }) {
  return <textarea className={withInvalid("ui-textarea", invalid, className)} {...rest} />;
}