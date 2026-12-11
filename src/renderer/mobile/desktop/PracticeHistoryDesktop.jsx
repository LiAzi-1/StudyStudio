import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import PracticeHistory from '../../pages/PracticeHistory.jsx';

/** 平板「练习历史」：直接复用桌面页面；打开单条记录的成绩页由 examFlow 承接 */
export default function PracticeHistoryDesktop({ onNavigate, examFlow }) {
  return (
    <DesktopPage>
      <PracticeHistory
        onBack={() => onNavigate?.('papers')}
        onOpenRecord={(record, returnPage) => examFlow?.openPracticeRecord?.(record, returnPage || 'history')}
      />
    </DesktopPage>
  );
}
