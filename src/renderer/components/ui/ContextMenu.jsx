import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * 通用桌面右键菜单：调用方自己维护打开状态与坐标 { x, y }，
 * 点击空白 / Esc / 页面滚动 / 窗口缩放时自动关闭。
 *
 * items: 数组，元素为
 *   { label, onClick, danger?, disabled?, icon?, key? } 或 { type: "separator" }
 */
export default function ContextMenu({ open, x = 0, y = 0, items = [], onClose }) {
  const menuRef = useRef(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    if (!open) return;
    const el = menuRef.current;
    const pad = 8;
    let left = x;
    let top = y;
    if (el) {
      const { innerWidth, innerHeight } = window;
      const rect = el.getBoundingClientRect();
      if (left + rect.width + pad > innerWidth) left = Math.max(pad, innerWidth - rect.width - pad);
      if (top + rect.height + pad > innerHeight) top = Math.max(pad, innerHeight - rect.height - pad);
    }
    setPos({ left, top });
  }, [open, x, y, items]);

  useEffect(() => {
    if (!open) return undefined;
    const close = () => onClose?.();
    const onDocDown = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) onClose?.();
    };
    const onKey = (event) => { if (event.key === "Escape") onClose?.(); };
    window.addEventListener("mousedown", onDocDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", onDocDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close, true);
      window.removeEventListener("blur", close);
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      ref={menuRef}
      className="ui-ctxmenu"
      style={{ position: "fixed", left: pos.left, top: pos.top, zIndex: 12000 }}
      role="menu"
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item, index) => (
        item?.type === "separator" ? (
          <div key={`sep-${index}`} className="ui-ctxmenu-sep" />
        ) : (
          <button
            key={item.key || item.label || index}
            type="button"
            role="menuitem"
            className={`ui-ctxmenu-item${item.danger ? " is-danger" : ""}`}
            disabled={item.disabled}
            onClick={(event) => {
              event.stopPropagation();
              if (item.disabled) return;
              onClose?.();
              Promise.resolve().then(() => item.onClick?.());
            }}
          >
            {item.icon ? <span className="ui-ctxmenu-icon">{item.icon}</span> : null}
            {item.label}
          </button>
        )
      ))}
    </div>,
    document.body,
  );
}
