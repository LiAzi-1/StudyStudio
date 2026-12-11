import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import Library from '../../pages/Library.jsx';

/**
 * 平板「题库练习 / 资料」：直接复用桌面 Library 页面（科目浏览/试卷列表/资料管理）。
 * 开卷（onOpenPaper/onStartPractice/onOpenRecord/onReviewPaper）的考试流转由
 * TabletApp 的 examFlow 承接（与桌面 handleOpenPaper / handleStartPractice 一致）。
 */
export default function LibraryDesktop({ onNavigate, examFlow, tab = 'practice', subjectId, onSelectSubject, practiceInitialTab = 'subjects' }) {
  return (
    <DesktopPage>
      <Library
        tab={tab === 'materials' ? 'materials' : 'practice'}
        practiceInitialTab={practiceInitialTab}
        subjectId={subjectId}
        onSelectSubject={onSelectSubject}
        onBack={() => onNavigate?.('subjects')}
        onTabChange={(tab) => onNavigate?.(tab === 'practice' ? 'papers' : 'materials')}
        onImport={() => onNavigate?.('import')}
        onHistory={() => onNavigate?.('history')}
        onGoAIGenerate={() => onNavigate?.('aiGen')}
        onOpenSettings={(section) => onNavigate?.('settings', section)}
        onStartPractice={examFlow?.startPractice}
        onOpenPaper={(paper) => examFlow?.openPaper?.(paper, 'papers')}
        onReviewPaper={(paper, options) => examFlow?.openReview?.(paper?.id, paper?.title, options)}
        onOpenRecord={(record, returnPage) => examFlow?.openPracticeRecord?.(record, returnPage || 'history')}
      />
    </DesktopPage>
  );
}
