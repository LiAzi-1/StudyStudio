import React from 'react';
import '../../translation-review.css';
import './paper-mobile.css';
import PaperReader from './PaperReader.jsx';
import { installMobilePaperBridge } from './mobilePaperApi.js';

// 同步安装 window.openexam 桥，供复用的桌面阅读组件直接调用
installMobilePaperBridge();

/**
 * 移动端完整阅读器入口：复用桌面 PaperReader 及其侧栏 / 浮窗 / 长难句 / 练习子组件，
 * 通过互通 HTTP 接口读写与桌面同源的数据。
 */
export default function PaperReaderMobile({ paperId, targetParagraphId = '', targetExampleText = '' }) {
  if (!paperId) return <div className="paper-loading">未选择试卷</div>;
  return (
    <div className="paper-mobile-scroll">
      <PaperReader
        paperId={paperId}
        targetParagraphId={targetParagraphId}
        targetExampleText={targetExampleText}
      />
    </div>
  );
}
