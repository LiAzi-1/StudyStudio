import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import AnalysisWindow from "./AnalysisWindow.jsx";
import { DialogProvider } from "./components/DialogProvider.jsx";
import { AchievementUnlockProvider } from "./components/AchievementUnlockCeremony.jsx";
// 公式排版基础样式必须在本项目样式之前加载，后面 .rich-question-content 的覆盖规则才生效
import "katex/dist/katex.min.css";
import "./styles.css";
import "./components/ui/ui.css";
import { applyFontScale, getFontScale } from "../shared/displaySettings.js";
import { installPolyfills } from "./utils/polyfills.js";

// 必须早于任何 pdf.js 调用（Electron 30 缺少 Promise.try，否则 PDF 解析会卡死）
installPolyfills();

// 兜底：确保启动（或热更新）时文字大小与持久化值一致
applyFontScale(getFontScale());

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

root.render(
  isAnalysisWindow ? (
    <DialogProvider>
      <AnalysisWindow />
    </DialogProvider>
  ) : (
    <DialogProvider>
      <AchievementUnlockProvider>
        <App />
      </AchievementUnlockProvider>
    </DialogProvider>
  )
);
