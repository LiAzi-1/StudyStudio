import React, { useCallback, useEffect, useState } from 'react';
import AIWorkbench from './pages/AIWorkbench.jsx';

/**
 * 独立分析窗口的渲染入口。
 *
 * 这个窗口和主窗口跑同一个前端包，只是 hash 不同（#analysis）：
 * 主窗口留着 AI 答疑，这里专心放电路图、分步化简图和计算步骤，
 * 用户可以拖到另一块屏幕，或者压在主窗口旁边对照着看。
 */
export default function AnalysisWindow() {
  const [launch, setLaunch] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await window.openexam?.analysisWindow?.getLaunch?.();
        if (!alive) return;
        if (!res?.success) {
          setError(res?.error || '没有拿到分析数据，请从主界面重新打开');
          return;
        }
        setLaunch({
          pluginId: res.pluginId,
          seed: res.seed || null,
          windowTitle: res.windowTitle || '',
        });
      } catch (err) {
        if (alive) setError(err?.message || String(err));
      }
    })();
    return () => { alive = false; };
  }, []);

  // 任务栏 / 标题栏直接显示题目，多开几个窗口也分得清
  useEffect(() => {
    if (!launch) return;
    const fromSeed = String(launch.seed?.text || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    const label = String(launch.windowTitle || '').trim() || fromSeed;
    document.title = label ? `${label} · AI 工作台` : 'AI 工作台';
  }, [launch]);

  const handleAskInChat = useCallback((prompt = '') => {
    try {
      window.openexam?.analysisWindow?.returnToChat?.({
        sessionId: String(launch?.seed?.sessionId || ''),
        prompt: String(prompt || ''),
      });
    } catch { /* 主窗口已关，忽略 */ }
  }, [launch]);

  if (error) {
    return (
      <div className="analysis-window-root">
        <div style={{ margin: 'auto', padding: 24, maxWidth: 420, fontSize: 13, lineHeight: 1.8, color: 'var(--danger)' }}>
          {error}
        </div>
      </div>
    );
  }

  if (!launch) {
    return (
      <div className="analysis-window-root">
        <div style={{ margin: 'auto', padding: 24, fontSize: 12.5, color: 'var(--muted)' }}>正在载入分析窗口…</div>
      </div>
    );
  }

  return (
    <div className="analysis-window-root">
      <AIWorkbench
        pluginId={launch.pluginId}
        seed={launch.seed}
        onBack={() => { window.openexam?.analysisWindow?.close?.(); }}
        onAskInChat={handleAskInChat}
        onOpenSettings={null}
        backLabel="关闭窗口"
        chatDefaultOpen={false}
      />
    </div>
  );
}
