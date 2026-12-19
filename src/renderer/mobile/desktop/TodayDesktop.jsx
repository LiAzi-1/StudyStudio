import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import Today from '../../pages/Today.jsx';
import { primeEnglishEntry } from '../english/EnglishDesktop.jsx';

/**
 * 平板「今日」：直接复用桌面 Today 页面（待办/复习队列/每日一练）。
 * 复习/每日一练/选词练习的启动流转由 useExamFlow 承接（与桌面 handleStartTodayReview 等一致）。
 */
export default function TodayDesktop({ onNavigate, flow }) {
  // 词语积累=英语词汇学习：进入英语「学习复习（背单词）」，语义与桌面 openEnglishMode('review') 一致，
  // 不再走 startPractice（会因题库为空弹「暂无题目」）。
  const openEnglishReview = (mode) => {
    primeEnglishEntry({ mode: mode || 'review', at: Date.now() });
    onNavigate?.('english');
  };
  return (
    <DesktopPage>
      <Today
        onStartDrill={() => onNavigate?.('papers')}
        onStartVocab={() => openEnglishReview('review')}
        onStartEssay={() => onNavigate?.('papers')}
        onOpenNotes={() => onNavigate?.('notes')}
        onStartReview={flow?.startTodayReview}
        onStartDailyPractice={flow?.startDailyPractice}
        onOpenDailyReview={(record) => flow?.openPracticeRecord(record, 'today')}
        onOpenImport={() => onNavigate?.('import')}
        onOpenMaterials={() => onNavigate?.('subjects')}
        onOpenEnglishReview={openEnglishReview}
      />
    </DesktopPage>
  );
}

