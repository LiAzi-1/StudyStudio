import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import Today from '../../pages/Today.jsx';

/**
 * 平板「今日」：直接复用桌面 Today 页面（待办/复习队列/每日一练）。
 * 复习/每日一练/选词练习的启动流转由 useExamFlow 承接（与桌面 handleStartTodayReview 等一致）。
 */
export default function TodayDesktop({ onNavigate, flow }) {
  return (
    <DesktopPage>
      <Today
        onStartDrill={() => onNavigate?.('papers')}
        onStartVocab={(item) => {
          const config = item?.config || {};
          flow?.startPractice(config.category || 'english', config.subCategory || 'all', { questionCount: 15, mode: 'practice', shuffle: true });
        }}
        onStartEssay={() => onNavigate?.('papers')}
        onOpenNotes={() => onNavigate?.('notes')}
        onStartReview={flow?.startTodayReview}
        onStartDailyPractice={flow?.startDailyPractice}
        onOpenDailyReview={(record) => flow?.openPracticeRecord(record, 'today')}
        onOpenImport={() => onNavigate?.('import')}
        onOpenMaterials={() => onNavigate?.('subjects')}
        onOpenEnglishReview={() => onNavigate?.('english')}
      />
    </DesktopPage>
  );
}
