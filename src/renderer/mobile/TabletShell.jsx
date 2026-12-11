import React from 'react';
import ThemeToggle from './ThemeToggle.jsx';

/**
 * 平板布局壳：左 rail + 顶 tabs + 主工作区。
 * 与桌面端 App.jsx 的骨架对齐（rail / workspace / tabs），让平板与电脑肌肉记忆一致。
 * 纯展示容器，导航通过 onNavigate 回调交给父组件 MobileApp 的 setPhase。
 */

const RAIL = [
  { key: 'subjects', label: '我的科目', icon: 'learn' },
  { key: 'notes', label: '笔记', icon: 'learn' },
  { key: 'wrong', label: '错题本', icon: 'wrong' },
  { key: 'english', label: '英语学习', icon: 'english' },
  { key: 'analytics', label: '分析报告', icon: 'stats' },
  { key: 'ai', label: 'AI助教', icon: 'ai' },
];

const TABS = [
  { key: 'today', label: '今日', phase: 'today' },
  { key: 'learn', label: '学习中心', phase: 'home' },
  { key: 'practice', label: '题库练习', phase: 'papers' },
  { key: 'ai', label: 'AI出卷', phase: 'aiGen' },
  { key: 'growth', label: '我的成长', phase: 'growth' },
];

function Icon({ name }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' };
  switch (name) {
    case 'home':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1V11z" /></svg>);
    case 'learn':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" /></svg>);
    case 'wrong':
      return (<svg viewBox="0 0 24 24" {...p}><circle cx="12" cy="12" r="10" /><path d="M15 9l-6 6m0-6l6 6" /></svg>);
    case 'english':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M4 5h9M8.5 3v2c0 4-2 7-5 9" /><path d="M13 20l4-10 4 10" /></svg>);
    case 'papers':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="M9 8h6M9 12h6" /></svg>);
    case 'stats':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M18 20V10M12 20V4M6 20v-6" /></svg>);
    case 'ai':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M12 2a2 2 0 0 1 2 2v3.73A2 2 0 0 1 12 11a2 2 0 0 1-2-2V5.73A2 2 0 0 1 12 2z" /><path d="M5 7h1a7 7 0 0 1 7 7v1a7 7 0 0 1-7 7H5" /></svg>);
    case 'search':
      return (<svg width="16" height="16" viewBox="0 0 24 24" {...p}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" /></svg>);
    case 'bell':
      return (<svg width="16" height="16" viewBox="0 0 24 24" {...p}><path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21a2 2 0 0 0 4 0" /></svg>);
    case 'quiz':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg>);
    case 'sentence':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M4 7h16M4 12h16M4 17h10" /></svg>);
    case 'writing':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>);
    case 'decks':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /></svg>);
    case 'import':
      return (<svg viewBox="0 0 24 24" {...p}><path d="M12 3v12" /><path d="m8 11 4 4 4-4" /><path d="M8 21h8a2 2 0 0 0 2-2v-3" /></svg>);
    case 'gear':
      return (<svg viewBox="0 0 24 24" {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>);
    default:
      return null;
  }
}

export default function TabletShell({ activeRail = 'home', activeTab = 'today', onNavigate, gatewayInfo, children }) {
  const go = (phase) => onNavigate && onNavigate(phase);
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');

  return (
    <div className="t-root">
      <div className="t-status">{hh}:{mm} · 已连接 · {gatewayInfo?.version ? `v${gatewayInfo.version}` : '网关'}</div>
      <div className="t-body">
        <aside className="t-rail">
          <div className="t-rail-logo">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path d="M4 19V5a2 2 0 0 1 2-2h9l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" stroke="var(--m-on-accent)" strokeWidth="2" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="t-rail-icons">
            {RAIL.map((item) => (
              <button
                key={item.key}
                className={`t-rail-ic${activeRail === item.key ? ' active' : ''}`}
                onClick={() => go(item.key === 'papers' ? 'papers' : item.key)}
                title={item.label}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
          <div className="t-rail-divider" />
          {/* 桌面 rail 底部：主控制台 + 系统设置 */}
          <button
            className={`t-rail-ic${activeRail === 'today' ? ' active' : ''}`}
            onClick={() => go('today')}
            title="主控制台"
          >
            <Icon name="home" />
            <span>主控制台</span>
          </button>
          <button
            className={`t-rail-ic${activeRail === 'settings' ? ' active' : ''}`}
            onClick={() => go('settings')}
            title="系统设置"
          >
            <Icon name="gear" />
            <span>系统设置</span>
          </button>
          <div className="t-rail-user" title="我的">学</div>
        </aside>

        <section className="t-workspace">
          <div className="t-topbar">
            <div className="t-brand"><span className="dot" /><b>StudyStudio</b></div>
            <div className="t-tabs">
              {TABS.map((tab) => (
                <button
                  key={tab.key}
                  className={`t-tab${activeTab === tab.key ? ' active' : ''}`}
                  onClick={() => go(tab.phase)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="spacer" />
            <div className="t-top-actions">
              <ThemeToggle />
              <button className="t-icon-btn" title="搜索"><Icon name="search" /></button>
              <button className="t-icon-btn" title="通知"><Icon name="bell" /></button>
            </div>
          </div>
          <div className="t-main">{children}</div>
        </section>
      </div>
    </div>
  );
}
