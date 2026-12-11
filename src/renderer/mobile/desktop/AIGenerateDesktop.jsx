import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import AIGenerate from '../../pages/AIGenerate.jsx';

/** 平板「AI出卷」：直接复用桌面页面；生成后开卷练习由 examFlow 承接 */
export default function AIGenerateDesktop({ onNavigate, examFlow }) {
  return (
    <DesktopPage>
      <AIGenerate
        onOpenPaper={(paper) => examFlow?.openPaper?.(paper, 'ai-generate')}
        onOpenSettings={() => onNavigate?.('settings', 'ai')}
      />
    </DesktopPage>
  );
}
