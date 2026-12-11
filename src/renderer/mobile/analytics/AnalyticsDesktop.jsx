import React from 'react';
import '../../styles.css';
import { DialogProvider } from '../../components/DialogProvider.jsx';
import Analytics from '../../pages/Analytics.jsx';
import { installAnalyticsBridge } from './analyticsBridge.js';

// 模块加载即安装 window.openexam.db 分析桥
installAnalyticsBridge();

/**
 * 平板「分析报告」：直接复用桌面 Analytics 页面（455 行），
 * 数据经互通 HTTP 与桌面同源。推荐练习/薄弱项练习由 useExamFlow 承接。
 */
export default function AnalyticsDesktop({ flow, onNavigate }) {
  return (
    <DialogProvider>
      <Analytics
        onOpenSettings={() => onNavigate?.('settings', 'ai')}
        onStartRecommend={flow?.startRecommend}
        onStartPractice={(category) => flow?.startPractice(category, 'all', { questionCount: 10, mode: 'practice', shuffle: true })}
      />
    </DialogProvider>
  );
}
