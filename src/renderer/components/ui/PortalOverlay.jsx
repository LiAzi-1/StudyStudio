import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export default function PortalOverlay({
  open,
  onClose,
  variant = "modal",
  side = "right",
  width,
  className = "",
  labelledBy,
  describedBy,
  closeOnOverlay = true,
  children,
}) {
  const panelRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => panelRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose?.();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const panelClass = variant === "drawer"
    ? `ui-drawer ui-drawer--${side}`
    : "ui-modal";

  const handleOverlayDown = (event) => {
    if (!closeOnOverlay) return;
    if (event.target === event.currentTarget) onClose?.();
  };

  const handlePanelKeyDown = (event) => {
    if (event.key !== "Tab") return;
    const nodes = panelRef.current?.querySelectorAll(FOCUSABLE);
    if (!nodes || !nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const panelStyle = width
    ? { "--ui-panel-width": typeof width === "number" ? `${width}px` : width }
    : undefined;

  return createPortal(
    <div className={`ui-overlay ui-overlay--${variant}`} onMouseDown={handleOverlayDown}>
      <div
        ref={panelRef}
        className={[panelClass, className].filter(Boolean).join(" ")}
        style={panelStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
        onKeyDown={handlePanelKeyDown}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}