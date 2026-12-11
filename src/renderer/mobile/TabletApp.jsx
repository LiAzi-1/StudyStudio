import React, { useEffect, useState } from 'react';
import { api, getToken } from './api.js';
import TabletShell from './TabletShell.jsx';
import MobileDecks from './MobileDecks.jsx';
import MobileApp from './MobileApp.jsx';
import { DialogProvider } from '../components/DialogProvider.jsx';
import EnglishDesktop from './english/EnglishDesktop.jsx';
import SubjectsDesktop from './subjects/SubjectsDesktop.jsx';
import WrongBookDesktop from './wrong/WrongBookDesktop.jsx';
import AnalyticsDesktop from './analytics/AnalyticsDesktop.jsx';
import NotesDesktop from './notes/NotesDesktop.jsx';
import TodayDesktop from './desktop/TodayDesktop.jsx';
import HomeDesktop from './desktop/HomeDesktop.jsx';
import LibraryDesktop from './desktop/LibraryDesktop.jsx';
import PracticeHistoryDesktop from './desktop/PracticeHistoryDesktop.jsx';
import ImportPaperDesktop from './desktop/ImportPaperDesktop.jsx';
import AIGenerateDesktop from './desktop/AIGenerateDesktop.jsx';
import GrowthCenterDesktop from './desktop/GrowthCenterDesktop.jsx';
import AchievementCenterDesktop from './desktop/AchievementCenterDesktop.jsx';
import SettingsDesktop from './desktop/SettingsDesktop.jsx';
import ExamDesktop from './desktop/ExamDesktop.jsx';
import AIHubDesktop from './desktop/AIHubDesktop.jsx';
import AIWorkbenchDesktop from './desktop/AIWorkbenchDesktop.jsx';
import useExamFlow from './desktop/useExamFlow.js';

// rail 高亮映射：与桌面 App.jsx 的 rail active 逻辑一致（工作区页面点亮「主控制台」）
const RAIL_OF = {
  subjects: 'subjects',
  materials: 'subjects',
  notes: 'notes',
  wrong: 'wrong',
  english: 'english',
  analytics: 'analytics',
  ai: 'ai',
  settings: 'settings',
  today: 'today',
};

// 顶部 tab 高亮映射：与桌面「今日/学习中心/题库练习/AI出卷/我的成长」一致，rail 页清空
const TAB_OF = {
  today: 'today',
  home: 'learn',
  papers: 'practice',
  aiGen: 'ai',
  growth: 'growth',
  achievements: 'growth',
};

/**
 * 平板主界面：一级 rail / 顶部 tabs 与桌面一致，所有页面直接复用桌面组件。
 * 考试/练习/成绩走 useExamFlow 全屏层（与桌面全屏分支一致）。
 */
function TabletMain() {
  const [phase, setPhase] = useState('today');
  const [refreshKey, setRefreshKey] = useState(0);
  const [settingsSection, setSettingsSection] = useState('');
  const [todayCount, setTodayCount] = useState(0);
  const [planTotal, setPlanTotal] = useState(0);
  const [assistantSubjectId, setAssistantSubjectId] = useState('');
  const [materialsSubjectId, setMaterialsSubjectId] = useState('');
  const [practiceView, setPracticeView] = useState('subjects');
  const [analysisLaunch, setAnalysisLaunch] = useState({ pluginId: '', seed: null, returnPage: '' });
  const [analysisReturnToken, setAnalysisReturnToken] = useState(0);

  const navigate = (key, section) => {
    setPhase(RAIL_OF[key] || key);
    if (key === 'settings') setSettingsSection(section || '');
    setRefreshKey((value) => value + 1);
  };

  const flow = useExamFlow({ goPhase: navigate, goAI: () => navigate('ai') });

  // 助教/科目页导航：与桌面 App.jsx handleSubjectNavigate 一致
  const subjectNavigate = (target, subject) => {
    if (target === 'ask-assistant') {
      setAssistantSubjectId(subject?.id || '');
      navigate('ai');
      return;
    }
    if (target === 'notes') return navigate('notes');
    if (target === 'materials') {
      setMaterialsSubjectId(subject?.id || '');
      navigate('materials');
      return;
    }
    if (target === 'papers') {
      setMaterialsSubjectId(subject?.id || '');
      setPracticeView('papers');
      navigate('papers');
      return;
    }
    if (target === 'wrong-book') return navigate('wrong');
    if (target === 'today') return navigate('today');
  };

  // 学科分析：同一窗口内嵌打开 AIWorkbench（与桌面一致）
  const openAnalysis = (pluginId, seed = null, returnPage = 'ai') => {
    setAnalysisLaunch({ pluginId, seed: seed || null, returnPage });
    navigate('analysis');
    return { mode: 'inline' };
  };

  // 分析窗口「回到 AI 答疑 / 记入笔记」事件：恢复会话 + 可选预填提问
  useEffect(() => {
    const off = window.openexam?.onAnalysisReturnToChat?.((payload) => {
      const sessionId = String(payload?.sessionId || '').trim();
      const prompt = String(payload?.prompt || '');
      if (sessionId) localStorage.setItem('openexam_ai_return_session', sessionId);
      if (prompt) localStorage.setItem('openexam_ai_prefill', JSON.stringify({ prompt }));
      navigate('ai');
      setAnalysisReturnToken((prev) => prev + 1);
    });
    return () => off?.();
  }, []);

  const returnToAssistantFromAnalysis = (prompt = '') => {
    try {
      const sessionId = String(analysisLaunch?.seed?.sessionId || '').trim();
      if (sessionId) localStorage.setItem('openexam_ai_return_session', sessionId);
      if (prompt) localStorage.setItem('openexam_ai_prefill', JSON.stringify({ prompt }));
    } catch { /* 忽略 */ }
    navigate('ai');
  };

  useEffect(() => {
    api.stats(7).then((data) => {
      setTodayCount(Number(data?.reviewedQuestions ?? data?.reviewedToday ?? 0));
      setPlanTotal(Number(data?.total) || Number(data?.planned) || 0);
    }).catch(() => {});
  }, [refreshKey]);

  // 考试/专项/结果：全屏层替代主壳（与桌面 App.jsx 三个全屏分支一致）
  if (flow.examPhase) {
    return <ExamDesktop flow={flow} />;
  }

  let content = null;
  if (phase === 'english') {
    content = <EnglishDesktop />;
  } else if (phase === 'wrong') {
    content = <WrongBookDesktop flow={flow} onNavigate={navigate} />;
  } else if (phase === 'analytics') {
    content = <AnalyticsDesktop flow={flow} onNavigate={navigate} />;
  } else if (phase === 'notes') {
    content = <NotesDesktop />;
  } else if (phase === 'ai') {
    // 平板「AI 助教」：直接复用桌面 AIHub（会话/AI 对话/插件动作/去分析）
    content = (
      <AIHubDesktop
        onNavigate={subjectNavigate}
        assistantSubjectId={assistantSubjectId}
        onOpenAnalysis={(pluginId, seed) => openAnalysis(pluginId, seed, 'ai')}
        returnToken={analysisReturnToken}
      />
    );
  } else if (phase === 'analysis') {
    // 平板「分析工作台」：直接复用桌面 AIWorkbench（内嵌打开，与桌面一致）
    content = (
      <AIWorkbenchDesktop
        launch={analysisLaunch}
        onBack={() => {
          if (analysisLaunch.returnPage === 'settings') navigate('settings', 'plugins');
          else navigate(analysisLaunch.returnPage || 'ai');
        }}
        onAskInChat={(prompt) => returnToAssistantFromAnalysis(prompt)}
        onNavigate={navigate}
      />
    );
  } else if (phase === 'subjects') {
    content = <SubjectsDesktop />;
  } else if (phase === 'today') {
    content = <TodayDesktop onNavigate={navigate} flow={flow} />;
  } else if (phase === 'home') {
    content = <HomeDesktop onNavigate={navigate} flow={flow} />;
  } else if (phase === 'papers' || phase === 'materials') {
    content = (
      <LibraryDesktop
        onNavigate={navigate}
        examFlow={flow}
        tab={phase}
        subjectId={materialsSubjectId}
        onSelectSubject={setMaterialsSubjectId}
        practiceInitialTab={phase === 'papers' ? practiceView : 'subjects'}
      />
    );
  } else if (phase === 'aiGen') {
    content = <AIGenerateDesktop onNavigate={navigate} examFlow={flow} />;
  } else if (phase === 'growth') {
    content = <GrowthCenterDesktop onNavigate={navigate} />;
  } else if (phase === 'achievements') {
    content = <AchievementCenterDesktop onNavigate={navigate} />;
  } else if (phase === 'history') {
    content = <PracticeHistoryDesktop onNavigate={navigate} examFlow={flow} />;
  } else if (phase === 'import') {
    content = (
      <ImportPaperDesktop
        onNavigate={navigate}
        onImportComplete={(payload) => {
          const paperId = String(payload?.paperId || '').trim();
          if (paperId) flow.openReview(paperId, payload?.title || payload?.fileName || '导入试卷');
        }}
      />
    );
  } else if (phase === 'settings') {
    content = (
      <SettingsDesktop
        onNavigate={navigate}
        initialSection={settingsSection}
        onOpenAnalysis={(pluginId, seed) => openAnalysis(pluginId, seed, 'settings')}
      />
    );
  } else {
    content = <MobileDecks />;
  }

  return (
    <TabletShell
      activeRail={RAIL_OF[phase] || 'today'}
      activeTab={TAB_OF[phase] || ''}
      onNavigate={navigate}
    >
      {content}
    </TabletShell>
  );
}

export default function TabletApp() {
  const [paired, setPaired] = useState(() => Boolean(getToken()));
  if (!paired) return <MobileApp onPaired={() => setPaired(true)} />;
  // DesktopProvider：练习流转与桌面页面共用 useDialog
  return (
    <DialogProvider>
      <TabletMain />
    </DialogProvider>
  );
}
