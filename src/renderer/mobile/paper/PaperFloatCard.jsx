import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const STORAGE_KEY = "studyStudio.english.floatPanels.v1";

function readRect(id) {
  try {
    const all = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "{}");
    return all[id] || null;
  } catch {
    return null;
  }
}

function writeRect(id, rect) {
  try {
    const all = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "{}");
    all[id] = rect;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch { /* 本地存储不可用时忽略 */ }
}

function removeRect(id) {
  try {
    const all = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "{}");
    delete all[id];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch { /* 本地存储不可用时忽略 */ }
}

function clampRect(rect, minWidth = 300, minHeight = 220) {
  const maxX = Math.max(0, window.innerWidth - 140);
  const maxY = Math.max(0, window.innerHeight - 80);
  return {
    x: Math.min(Math.max(0, rect.x), maxX),
    y: Math.min(Math.max(0, rect.y), maxY),
    w: Math.max(minWidth, Math.min(rect.w, window.innerWidth - rect.x)),
    h: Math.max(minHeight, Math.min(rect.h, window.innerHeight - rect.y)),
  };
}

export default function PaperFloatCard({
  id, title, initial, z, onClose, onFocus, children,
}) {
  const [rect, setRect] = useState(() => clampRect(readRect(id) || initial));
  const dragRef = useRef(null);

  useEffect(() => {
    if (!readRect(id)) writeRect(id, rect);
  }, [id]);

  const update = (next) => {
    const clamped = clampRect(next);
    setRect(clamped);
    writeRect(id, clamped);
  };

  const beginDrag = (event) => {
    if (event.button !== 0 || event.target.closest("button,input,textarea,select,a")) return;
    onFocus?.();
    event.preventDefault();
    const start = { x: rect.x, y: rect.y, px: event.clientX, py: event.clientY };
    const move = (moveEvent) => update({
      ...rect,
      x: start.x + moveEvent.clientX - start.px,
      y: start.y + moveEvent.clientY - start.py,
    });
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const beginResize = (event) => {
    if (event.button !== 0) return;
    onFocus?.();
    event.preventDefault();
    event.stopPropagation();
    const start = { w: rect.w, h: rect.h, px: event.clientX, py: event.clientY };
    const move = (moveEvent) => update({
      ...rect,
      w: start.w + moveEvent.clientX - start.px,
      h: start.h + moveEvent.clientY - start.py,
    });
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return createPortal(
    <section
      className="paper-float-card"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: z }}
      onPointerDown={() => onFocus?.()}
    >
      <header className="paper-float-head" onPointerDown={beginDrag}>
        <strong className="paper-float-title">{title}</strong>
        <span className="tw-spacer" />
        <button
          type="button"
          className="paper-float-close"
          aria-label="关闭浮窗"
          onClick={() => onClose?.()}
        >
          ×
        </button>
      </header>
      <div className="paper-float-body">{children}</div>
      <span className="paper-float-resize" onPointerDown={beginResize} aria-hidden="true" />
    </section>,
    document.body,
  );
}