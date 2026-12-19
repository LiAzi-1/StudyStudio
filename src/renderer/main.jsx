import React from "react";
import { createRoot } from "react-dom/client";
import * as ReactDOMNamespace from "react-dom";
import * as ReactDOMClientNamespace from "react-dom/client";
import * as jsxRuntimeNamespace from "react/jsx-runtime";
import App from "./App.jsx";
const AnalysisWindow = React.lazy(() => import("./AnalysisWindow.jsx"));
import { DialogProvider } from "./components/DialogProvider.jsx";
import { AchievementUnlockProvider } from "./components/AchievementUnlockCeremony.jsx";
// 公式排版基础样式必须在本项目样式之前加载，后面 .rich-question-content 的覆盖规则才生效
import "katex/dist/katex.min.css";
import "./styles.css";
import "./components/ui/ui.css";
// 纸感手绘设计系统（在基础样式之后加载，覆盖令牌与外壳外观）
import "./paper-theme.css";
import { applyFontScale, getFontScale } from "../shared/displaySettings.js";
import { installPolyfills } from "./utils/polyfills.js";
import { getColorBlind, applyColorBlind, disableSpellcheck } from "./utils/a11yPrefs.js";

// 必须早于任何 pdf.js 调用（Electron 30 缺少 Promise.try，否则 PDF 解析会卡死）
installPolyfills();

// 兜底：确保启动（或热更新）时文字大小与持久化值一致
applyFontScale(getFontScale());

// W12：恢复色盲友好配色，并全局关闭拼写检查（避免中文/术语被画红线）
applyColorBlind(getColorBlind());
disableSpellcheck();

// 外置插件运行时：把宿主的 React / ReactDOM 渲染器 / 通信桥暴露出去，
// 插件页面代码（plugin://<id>/web/plugin.js）运行时复用同一份实例，避免双 React。
if (typeof window !== "undefined") {
  window.__STUDIO_HOST__ = {
    React,
    // 完整导出 react-dom / react-dom/client 命名空间，插件打包时把它作为 react-dom 的替身
    ReactDOM: ReactDOMNamespace,
    ReactDOMClient: ReactDOMClientNamespace,
    // JSX 运行时（react/jsx-runtime）：插件打包时作为 "react/jsx-runtime" 的替身，保证单 React 实例
    jsxRuntime: jsxRuntimeNamespace,
    // 与插件共享同一份 IPC 桥，插件用 window.openexam 即可读写自己的数据
    get bridge() { return window.openexam; },
  };
}

// 双端实时互通：移动端写入后主进程推送，转成页面可监听的 DOM 事件
if (typeof window !== "undefined" && window.openexam?.interop?.onDataChanged) {
  window.openexam.interop.onDataChanged((payload) => {
    try {
      window.dispatchEvent(new CustomEvent("studystudio:data-changed", { detail: payload }));
    } catch {
      /* 忽略 */
    }
  });
}

const root = createRoot(document.getElementById("root"));

// 学科分析是独立窗口：同一个包，按 hash 分成两种界面。
// 主窗口走完整 App，分析窗口只挂工作台，省掉侧边栏和导航。
const isAnalysisWindow = String(window.location.hash || "").replace(/^#/, "").startsWith("analysis");

// 懒加载页面的统一占位：首帧/切页时用骨架屏贴合真实布局，减少白屏跳变（W12-8 骨架懒加载）
function RouteFallback() {
  return (
    <div style={{ display: "flex", height: "100vh", width: "100vw", background: "var(--app-bg, #f4f5f8)" }}>
      <div className="ss-skeleton" style={{ width: 220, margin: 16, borderRadius: 16 }} />
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 16, padding: "16px 24px 24px 8px" }}>
        <div className="ss-skeleton" style={{ height: 44, width: "60%", maxWidth: 520 }} />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14 }}>
          {[0, 1, 2, 3].map((i) => <div key={i} className="ss-skeleton" style={{ height: 84 }} />)}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 16, flex: 1 }}>
          <div className="ss-skeleton" style={{ minHeight: 200 }} />
          <div className="ss-skeleton" style={{ minHeight: 200 }} />
        </div>
      </div>
    </div>
  );
}

root.render(
  <React.Suspense fallback={<RouteFallback />}>
    {isAnalysisWindow ? (
      <DialogProvider>
        <AnalysisWindow />
      </DialogProvider>
    ) : (
      <DialogProvider>
        <AchievementUnlockProvider>
          <App />
        </AchievementUnlockProvider>
      </DialogProvider>
    )}
  </React.Suspense>
);
