import React from 'react';
import '../../translation-review.css';
import '../../pages/english/english-home.css';
import '../../pages/english/writing-pane.css';
import './english-desktop.css';
import EnglishHome from '../../pages/english/EnglishHome.jsx';
import { installTranslationReviewBridge } from './translationReviewBridge.js';

// 模块加载即安装 window.openexam 桥，供复用的桌面组件直接调用（与 mobilePaperApi 同理）
installTranslationReviewBridge();

/**
 * 平板英语学习区：直接渲染桌面的 EnglishHome（= TranslationReview），
 * 数据经互通 HTTP 与桌面同源，视觉与桌面端完全一致。
 */
export default function EnglishDesktop() {
  return (
    <div className="eh-desktop">
      <EnglishHome />
    </div>
  );
}
