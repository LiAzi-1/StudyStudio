import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import AIWorkbench from '../../pages/AIWorkbench.jsx';

/**
 * 平板「分析工作台」：直接复用桌面 AIWorkbench（插件编排 solve/extract/transform/
 * solvePower/explain/assist + 会话分析落盘）。onBack/onAskInChat 由 TabletApp 接驳。
 */
export default function AIWorkbenchDesktop({ launch, onBack, onAskInChat, onNavigate }) {
  return (
    <DesktopPage>
      <AIWorkbench
        pluginId={launch?.pluginId}
        seed={launch?.seed}
        onBack={onBack}
        onAskInChat={onAskInChat}
        onOpenSettings={(section) => onNavigate?.('settings', section || 'plugins')}
      />
    </DesktopPage>
  );
}
