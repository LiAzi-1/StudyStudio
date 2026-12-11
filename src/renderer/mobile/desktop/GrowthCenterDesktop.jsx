import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import GrowthCenter from '../../pages/GrowthCenter.jsx';

/** 平板「我的成长」：直接复用桌面 GrowthCenter（成长曲线/成就入口） */
export default function GrowthCenterDesktop({ onNavigate }) {
  return (
    <DesktopPage>
      <GrowthCenter
        onOpenAchievements={() => onNavigate?.('achievements')}
        onStartPractice={() => onNavigate?.('papers')}
      />
    </DesktopPage>
  );
}
