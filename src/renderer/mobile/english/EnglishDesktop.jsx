import React, { useEffect, useState } from 'react';
import '../../translation-review.css';
import '../../pages/english/english-home.css';
import '../../pages/english/writing-pane.css';
import './english-desktop.css';
import EnglishHome from '../../pages/english/EnglishHome.jsx';
import { installTranslationReviewBridge } from './translationReviewBridge.js';

// 模块加载即安装 window.openexam 桥，供复用的桌面组件直接调用（与 mobilePaperApi 同理）
installTranslationReviewBridge();

// 平板导航 navigate('english') 无法携带 props（TabletApp 不便改动），
// 用模块级变量把「进入英语的入口意图」从 TodayDesktop 透传到本组件（语义同桌面 openEnglishMode）。
let pendingEntry = null;
export function primeEnglishEntry(entry) {
  pendingEntry = entry || null;
}

/**
 * 平板英语学习区：直接渲染桌面的 EnglishHome（= TranslationReview），
 * 数据经互通 HTTP 与桌面同源，视觉与桌面端完全一致。
 */
export default function EnglishDesktop() {
  // 挂载时捕获一次入口意图（如 {mode:'review'}），冻结为本次会话的 entry 传给 EnglishHome。
  const [entry] = useState(() => pendingEntry);
  useEffect(() => { pendingEntry = null; }, []);
  return (
    <div className="eh-desktop">
      <EnglishHome entry={entry} />
    </div>
  );
}
