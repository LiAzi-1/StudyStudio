import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板工作台（今日）：三栏 — 今日计划 / 进度+快捷入口 / 7天趋势+提醒。
 * 数据直接来自互通网关 api，与桌面端同库。
 */
export default function TabletHome({ onNavigate, refreshKey = 0 }) {
  const [stats, setStats] = useState(null);
  const [decks, setDecks] = useState([]);
  const [todos, setTodos] = useState([]);
  const [wrongCount, setWrongCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [s, d, t, w] = await Promise.all([
          api.stats(7).catch(() => null),
          api.decks().catch(() => ({ decks: [] })),
          api.todos().catch(() => ({ items: [] })),
          api.wrong().catch(() => ({ items: [] })),
        ]);
        if (!alive) return;
        setStats(s);
        setDecks(d?.decks || []);
        setTodos(Array.isArray(t?.items) ? t.items : (Array.isArray(t) ? t : []));
        setWrongCount(Array.isArray(w?.items) ? w.items.length : (Array.isArray(w) ? w.length : 0));
      } catch (err) {
        if (alive) setError(err?.message || '加载失败');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [refreshKey]);

  const todayStats = stats?.today || null;
  const ringPercent = todayStats && todayStats.total > 0 ? Math.round(Number(todayStats.accuracy) || 0) : 0;
  const daily = Array.isArray(stats?.daily) && stats.daily.length
    ? stats.daily.slice(-7)
    : Array.from({ length: 7 }, () => ({ total: 0 }));
  const maxDaily = daily.reduce((m, day) => Math.max(m, Number(day.total) || 0), 0) || 1;

  const quickItems = [
    { key: 'decks', label: '英语词库', ico: '词', cls: '', count: decks.length ? `${decks.length} 词库` : '词库', phase: 'decks' },
    { key: 'today', label: '今日复习', ico: '复', cls: 'am', count: '到期复习', phase: 'today' },
    { key: 'papers', label: '试卷题库', ico: '卷', cls: 'sk', count: '刷题', phase: 'papers' },
    { key: 'wrong', label: '错题本', ico: '错', cls: 'rs', count: wrongCount ? `${wrongCount} 题` : '错题', phase: 'wrong' },
    { key: 'ai', label: 'AI 助教', ico: 'AI', cls: 'vi', count: '在线', phase: 'ai' },
    { key: 'notes', label: '笔记', ico: '记', cls: 'gr', count: '笔记', phase: 'notes' },
  ];

  const planItems = todos.slice(0, 6).map((todo, i) => {
    const done = Boolean(todo.done ?? todo.completed ?? todo.checked);
    return {
      time: todo.time || (i < 2 ? '已完成' : '--:--'),
      title: todo.title || todo.content || todo.text || '待办事项',
      desc: todo.subject || todo.note || '',
      state: done ? 'ok' : (i === 2 ? 'doing' : ''),
    };
  });
  while (planItems.length < 4) planItems.push({ time: '--:--', title: '暂无安排', desc: '去桌面端添加今日计划', state: '' });

  return (
    <div className="t-cols">
      {/* 左：今日计划 */}
      <div className="t-col" style={{ flex: '0 0 210px' }}>
        <div className="t-col-head"><span className="l">今日计划</span><span className="r">{new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })}</span></div>
        <div className="t-col-body">
          {loading ? <p style={{ color: 'var(--m-muted)', fontSize: 12 }}>加载中…</p> : error ? <p style={{ color: 'var(--m-red)', fontSize: 12 }}>{error}</p> : (
            <>
              {planItems.map((item, i) => (
                <div className="t-plan-item" key={i}>
                  <div className="t-plan-time">{item.time}</div>
                  <div className="t-plan-task"><div className="t">{item.title}</div>{item.desc ? <div className="d">{item.desc}</div> : null}</div>
                  <div className={`t-plan-dot ${item.state}`} />
                </div>
              ))}
              <div className="t-divider" />
              <div style={{ fontSize: 11, color: 'var(--m-muted-2)', lineHeight: 1.6 }}>
                已完成 <b style={{ color: 'var(--m-accent)' }}>{planItems.filter(p => p.state === 'ok').length}/{planItems.length}</b> 项
              </div>
            </>
          )}
        </div>
      </div>

      {/* 中：进度 + 快捷入口 */}
      <div className="t-col" style={{ flex: 1 }}>
        <div className="t-col-head"><span className="l">学习进度</span><span className="r">今日</span></div>
        <div className="t-col-body">
          <div className="t-ring-row">
            <div className="t-ring" style={{ background: `conic-gradient(var(--m-accent) 0 ${ringPercent}%, var(--m-track) ${ringPercent}% 100%)` }}>
              <b>{ringPercent}%</b>
            </div>
            <div>
              <div className="t-ring-title">今日正确率</div>
              <div className="t-ring-sub">完成 {todayStats?.total || 0} 题 · {todayStats?.minutes || 0} 分钟</div>
              <div className="t-ring-tags">
                <span>连续 <b>{stats?.streak || 0}</b> 天</span>
                <span>场次 <b>{todayStats?.sessions || 0}</b></span>
              </div>
            </div>
          </div>

          <div className="t-sec-label">快捷入口</div>
          <div className="t-quick-grid">
            {quickItems.map((item) => (
              <button key={item.key} className="t-quick" onClick={() => onNavigate(item.phase)}>
                <span className={`t-quick-ico ${item.cls}`}>{item.ico}</span>
                <span className="t-quick-label">{item.label}</span>
                <span className="t-quick-count">{item.count}</span>
              </button>
            ))}
          </div>

          <div className="t-sec-label">继续学习</div>
          <button className="t-continue" onClick={() => onNavigate('decks')}>
            <span className="t-continue-ico">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M8 5v14l11-7L8 5z" fill="var(--m-on-accent)" /></svg>
            </span>
            <div className="t-continue-main">
              <div className="t-continue-title">{decks[0]?.name || '英语词库'}</div>
              <div className="t-continue-sub">观看 · 跟打 · 小测</div>
            </div>
            <span className="t-continue-go">继续 ›</span>
          </button>
        </div>
      </div>

      {/* 右：7天趋势 + 提醒 */}
      <div className="t-col" style={{ flex: '0 0 220px' }}>
        <div className="t-col-head"><span className="l">近 7 天</span></div>
        <div className="t-col-body">
          <div className="t-mini-chart">
            {daily.map((day, index) => (
              <span key={index} className="bar" style={{ height: `${Math.max(6, Math.round((Number(day.total) || 0) / maxDaily * 100))}%` }} />
            ))}
          </div>
          <div className="t-mini-labels">
            {['一', '二', '三', '四', '五', '六', '今'].map((d, i) => (
              <span key={i} style={i === 6 ? { color: 'var(--m-amber)' } : null}>{d}</span>
            ))}
          </div>
          <div className="t-divider" />
          <div style={{ fontSize: 11, color: 'var(--m-muted-2)' }}>连续打卡</div>
          <div style={{ fontFamily: 'var(--m-serif)', fontSize: 26, fontWeight: 800, color: 'var(--m-accent)', lineHeight: 1.1 }}>
            {stats?.streak || 0} <span style={{ fontSize: 12, color: 'var(--m-muted)' }}>天</span>
          </div>
          <div className="t-divider" />
          {wrongCount > 0 ? (
            <div className="t-remind"><b>错题提醒</b><br />有 {wrongCount} 道错题待复习，建议重做。</div>
          ) : (
            <div className="t-weak"><b>学习状态良好</b><br />继续保持今日节奏。</div>
          )}
        </div>
      </div>
    </div>
  );
}
