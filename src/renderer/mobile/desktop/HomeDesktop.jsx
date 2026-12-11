import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import { OriginalHomePage } from '../../App.jsx';

/**
 * 平板「学习中心」：直接复用桌面 App 内嵌的 OriginalHomePage（刷题统计/科目饼图/知识图谱）。
 * 组件从 App.jsx 具名导出，桌面端渲染逻辑零拷贝；分类练习/知识点练习由 useExamFlow 承接。
 */
export default function HomeDesktop({ onNavigate, flow }) {
  return (
    <DesktopPage>
      <OriginalHomePage
        onGoAIGenerate={() => onNavigate?.('aiGen')}
        onOpenPractice={() => onNavigate?.('papers')}
        onOpenWrongBook={() => onNavigate?.('wrong')}
        onOpenHistory={() => onNavigate?.('history')}
        onOpenAnalytics={() => onNavigate?.('analytics')}
        onOpenNotes={() => onNavigate?.('notes')}
        onStartRecommend={flow?.startRecommend}
        onStartCategory={(category) => flow?.startPractice(category, 'all', { questionCount: 10, mode: 'practice', shuffle: true })}
        onStartKnowledgePractice={flow?.startKnowledgePractice}
      />
    </DesktopPage>
  );
}
