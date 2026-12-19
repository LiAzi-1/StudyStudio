import React, { useEffect, useRef, useState } from "react";

/**
 * 通用外置插件页面挂载器。
 *
 * 插件前端代码不再编进宿主，而是随插件目录分发到 <插件根>/<id>/web/plugin.js，
 * 通过 plugin:// 协议在运行时被动态 import() 加载。支持两种约定：
 *   1) export default React 组件 → 直接渲染；
 *   2) export function mount(el, ctx) → 把页面挂到 el 上（返回可选清理函数）。
 *
 * ctx 提供宿主的 React（同一实例）、window.openexam 通信桥、pluginId。
 */
export default function PluginPage({ pluginId, ...rest }) {
  const mountRef = useRef(null);
  const [Comp, setComp] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!pluginId) return undefined;
    let cancelled = false;
    let cleanup = null;
    setComp(null);
    setError(null);

    (async () => {
      try {
        const url = `plugin://${encodeURIComponent(pluginId)}/web/plugin.js`;
        const mod = await import(/* @vite-ignore */ url);
        if (cancelled) return;
        if (typeof mod.mount === "function") {
          const host = window.__STUDIO_HOST__ || {};
          const maybe = mod.mount(mountRef.current, {
            React: host.React || React,
            bridge: host.bridge || window.openexam,
            pluginId,
          });
          if (typeof maybe === "function") cleanup = maybe;
          else if (maybe && typeof maybe.dispose === "function") cleanup = () => maybe.dispose();
        } else if (mod.default) {
          setComp(() => mod.default);
        } else {
          throw new Error("插件未导出 default 组件或 mount(el, ctx)");
        }
      } catch (err) {
        if (!cancelled) setError(err);
      }
    })();

    return () => {
      cancelled = true;
      if (typeof cleanup === "function") {
        try { cleanup(); } catch { /* 忽略插件清理异常 */ }
      }
    };
  }, [pluginId]);

  if (error) {
    return (
      <div className="page-view">
        <div style={{ maxWidth: 640, margin: "96px auto", textAlign: "center", color: "var(--muted)", padding: "0 24px" }}>
          <div style={{ width: 56, height: 56, borderRadius: 16, background: "var(--accent-soft)", color: "var(--accent-ink)", display: "grid", placeItems: "center", margin: "0 auto 18px", fontSize: 22, fontWeight: 700 }}>
            {Array.from(pluginId || "P")[0]}
          </div>
          <h2 style={{ fontSize: 18, color: "var(--text)", margin: "0 0 8px" }}>插件加载失败</h2>
          <p style={{ fontSize: 13.5, lineHeight: 1.7, wordBreak: "break-word" }}>
            无法加载外置插件「{pluginId}」的学习页：{String((error && error.message) || error)}
          </p>
        </div>
      </div>
    );
  }

  if (Comp) return <Comp {...rest} />;

  return <div className="page-view" ref={mountRef} data-plugin-id={pluginId} />;
}
