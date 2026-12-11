import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import ImportPaper from '../../pages/ImportPaper.jsx';

/**
 * 平板「导入试卷」：直接复用桌面页面（识别/暂存/入库）。
 * AI 识别进度事件经通用桥 events.drain 轮询驱动，与桌面体验一致。
 */
export default function ImportPaperDesktop({ onNavigate, onImportComplete }) {
  return (
    <DesktopPage>
      <ImportPaper
        onBack={() => onNavigate?.('papers')}
        onImportComplete={onImportComplete}
        onOpenSettings={() => onNavigate?.('settings', 'ai')}
      />
    </DesktopPage>
  );
}
