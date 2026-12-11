import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import AchievementCenter from '../../pages/AchievementCenter.jsx';

/** 平板「成就中心」：直接复用桌面 AchievementCenter */
export default function AchievementCenterDesktop({ onNavigate }) {
  return (
    <DesktopPage>
      <AchievementCenter onBack={() => onNavigate?.('growth')} />
    </DesktopPage>
  );
}
