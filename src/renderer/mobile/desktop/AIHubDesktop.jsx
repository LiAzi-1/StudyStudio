import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import AIHub from '../../pages/AIHub.jsx';

/**
 * 平板「AI 助教」：直接复用桌面 AIHub（会话列表/AI 对话/动作执行/学科插件）。
 * 流式回复经通用桥 events.drain 轮询驱动；「去分析」走内嵌 AIWorkbench（与桌面一致）。
 */
export default function AIHubDesktop({ onNavigate, assistantSubjectId, onOpenAnalysis, returnToken }) {
  return (
    <DesktopPage>
      <AIHub
        onNavigate={onNavigate}
        assistantSubjectId={assistantSubjectId}
        onOpenSettings={(section) => onNavigate?.('settings', section || 'ai')}
        onOpenAnalysis={onOpenAnalysis}
        returnToken={returnToken}
      />
    </DesktopPage>
  );
}
