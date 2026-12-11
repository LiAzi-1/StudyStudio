import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板统计三栏：左 今日核心指标 / 中 近 7 天练习柱状 / 右 本周汇总与趋势解读。
 * 用一屏把「今天怎么样、这周怎么样、哪里弱」看清。
 */
export default function TabletStats({ refreshKey = 0 }) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.stats(7)
      .then((data) => { if (alive) setStats(data); })
      .catch(() => { if (alive) setStats(null); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [refreshKey]);

  const today = stats?.today || { total: 0, accuracy: 0, minutes: 0, sessions: 0 };
  const daily = Array.isArray(stats?.daily) ? stats.daily : [];
  const streak = stats?.streak || 0;
  const maxTotal = daily.reduce((max, day) => Math.max(max, Number(day.total) || 0), 0) || 1;

  const weekTotal = daily.reduce((sum, day) => sum + (Number(day.total) || 0), 0);
  const weekWeighted = daily.reduce((sum, day) => sum + (Number(day.total) || 0) * (Number(day.accuracy) || 0), 0);
  const weekAccuracy = weekTotal > 0 ? Math.round(weekWeighted / weekTotal) : 0;
  const activeDays = daily.filter((day) => (Number(day.total) || 0) > 0).length;
  const bestDay = daily.reduce((best, day) => {
    if (!(Number(day.total) > 0)) return best;
    if (!best || Number(day.accuracy) > Number(best.accuracy)) return day;
    return best;
  }, null);

  return (
    <div className="t-cols">
      {/* 左：今日核心指标 */}
      <div className="t-col" style={{ flex: '0 0 240px' }}>
        <div className="t-col-head"><span className="l">今日概览</span></div>
        <div className="t-col-body">
          <div className="t-ring-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
            <div
              className="t-ring"
              style={{ background: `conic-gradient(var(--m-accent) 0 ${today.accuracy || 0}%, var(--m-track) ${today.accuracy || 0}% 100%)` }}
            >
              <b>{today.accuracy || 0}%</b>
            </div>
            <div>
              <div className="t-ring-title">{today.total || 0} 题</div>
              <div className="t-ring-sub">今日练习 · 正确率 {today.accuracy || 0}%</div>
              <div className="t-ring-tags">
                <span><b>{today.minutes || 0}</b> 分钟</span>
                <span><b>{today.sessions || 0}</b> 场</span>
              </div>
            </div>
          </div>
          <div className="t-divider" />
          <div className="t-sec-label">连续学习</div>
          <div style={{ fontFamily: 'var(--m-serif)', fontSize: 26, fontWeight: 700, color: 'var(--m-amber)' }}>{streak} 天</div>
          <div style={{ fontSize: 11, color: 'var(--m-muted-2)', marginTop: 4 }}>
            {streak >= 7 ? '保持得不错，继续稳住节奏。' : '每天练一点，连续天数会累积起来。'}
          </div>
          <div className="t-weak" style={{ marginTop: 14 }}>
            今日已练 <b>{today.total || 0}</b> 题，累计 <b>{today.minutes || 0}</b> 分钟。
          </div>
        </div>
      </div>

      {/* 中：近 7 天 */}
      <div className="t-col" style={{ flex: 1 }}>
        <div className="t-col-head"><span className="l">近 7 天练习</span><span className="r">共 {weekTotal} 题</span></div>
        <div className="t-col-body">
          {loading ? (
            <p style={{ color: 'var(--m-muted)', fontSize: 12 }}>加载中…</p>
          ) : daily.length ? (
            <>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, height: 160, padding: '8px 2px 0' }}>
                {daily.map((day) => {
                  const total = Number(day.total) || 0;
                  const h = Math.max(4, Math.round((total / maxTotal) * 130));
                  return (
                    <div key={day.date} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span style={{ fontSize: 10, color: 'var(--m-muted-2)', fontFamily: 'var(--m-serif)' }}>{total}</span>
                      <div style={{ width: '100%', maxWidth: 34, height: h, borderRadius: '4px 4px 2px 2px', background: 'linear-gradient(180deg, var(--m-accent), var(--m-accent-deep))' }} title={`${day.date} · ${total} 题 · ${day.accuracy || 0}%`} />
                      <span style={{ fontSize: 9, color: 'var(--m-muted-2)', whiteSpace: 'nowrap' }}>{String(day.date).slice(5)}</span>
                    </div>
                  );
                })}
              </div>
              <div className="t-divider" />
              <div className="t-sec-label">每天正确率</div>
              {daily.map((day) => (
                <div key={day.date} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 0' }}>
                  <span style={{ width: 46, fontSize: 10.5, color: 'var(--m-muted-2)' }}>{String(day.date).slice(5)}</span>
                  <div style={{ flex: 1, height: 6, borderRadius: 99, background: 'var(--m-card-2)', overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${Math.min(Number(day.accuracy) || 0, 100)}%`, background: 'var(--m-sky)', borderRadius: 99 }} />
                  </div>
                  <span style={{ width: 66, textAlign: 'right', fontSize: 10.5, color: 'var(--m-muted)' }}>
                    {day.total || 0} 题 · {day.accuracy || 0}%
                  </span>
                </div>
              ))}
            </>
          ) : (
            <p style={{ color: 'var(--m-muted-2)', fontSize: 11.5 }}>近 7 天还没有练习记录，去题库或背词开始吧。</p>
          )}
        </div>
      </div>

      {/* 右：本周汇总 */}
      <div className="t-col" style={{ flex: '0 0 250px' }}>
        <div className="t-col-head"><span className="l">本周汇总</span></div>
        <div className="t-col-body">
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div className="t-card" style={{ padding: '10px 12px' }}>
              <div style={{ fontSize: 10, color: 'var(--m-muted-2)' }}>总题量</div>
              <div style={{ fontFamily: 'var(--m-serif)', fontSize: 22, color: 'var(--m-accent)' }}>{weekTotal}</div>
            </div>
            <div className="t-card" style={{ padding: '10px 12px' }}>
              <div style={{ fontSize: 10, color: 'var(--m-muted-2)' }}>平均正确率</div>
              <div style={{ fontFamily: 'var(--m-serif)', fontSize: 22, color: 'var(--m-sky)' }}>{weekAccuracy}%</div>
            </div>
            <div className="t-card" style={{ padding: '10px 12px' }}>
              <div style={{ fontSize: 10, color: 'var(--m-muted-2)' }}>练习天数</div>
              <div style={{ fontFamily: 'var(--m-serif)', fontSize: 22 }}>{activeDays}<span style={{ fontSize: 11, color: 'var(--m-muted-2)' }}> / {daily.length || 7}</span></div>
            </div>
            <div className="t-card" style={{ padding: '10px 12px' }}>
              <div style={{ fontSize: 10, color: 'var(--m-muted-2)' }}>连续学习</div>
              <div style={{ fontFamily: 'var(--m-serif)', fontSize: 22, color: 'var(--m-amber)' }}>{streak}</div>
            </div>
          </div>
          <div className="t-sec-label">趋势解读</div>
          {bestDay ? (
            <div className="t-weak">
              状态最好的是 <b>{String(bestDay.date).slice(5)}</b>，做了 <b>{bestDay.total}</b> 题，正确率 <b>{bestDay.accuracy}%</b>。
            </div>
          ) : (
            <div className="t-weak">本周暂无练习高峰，先完成一次小练习建立基线。</div>
          )}
          <div className="t-remind" style={{ marginTop: 8 }}>
            {weekAccuracy >= 80
              ? <>整体正确率 <b>{weekAccuracy}%</b> 不错，可以尝试提高题目难度。</>
              : <>当前正确率 <b>{weekAccuracy}%</b>，建议优先复习错题本里的薄弱题型。</>}
          </div>
        </div>
      </div>
    </div>
  );
}
