import React from 'react';
import DesktopPage from './DesktopPage.jsx';
import Settings from '../../pages/Settings.jsx';

/**
 * 平板「系统设置」：直接复用桌面 Settings 全部分区（AI 配置/运行环境/插件/存储/互通/备份）。
 * 文件对话框类操作（导入备份/选择目录/安装插件包）由桌面桥降级为 canceled；
 * InteropPanel 的开关会真实启停电脑端互通服务（远程改开/关与桌面行为一致）。
 */
export default function SettingsDesktop({ onNavigate, initialSection, onOpenAnalysis }) {
  return (
    <DesktopPage>
      <Settings
        onBack={() => onNavigate?.('today')}
        initialSection={initialSection || ''}
        onProfileSaved={() => {}}
        onOpenAnalysis={onOpenAnalysis}
        onOpenPractice={(pluginId) => onNavigate?.(pluginId && pluginId !== 'english-learning' ? 'ai' : 'english')}
      />
    </DesktopPage>
  );
}
