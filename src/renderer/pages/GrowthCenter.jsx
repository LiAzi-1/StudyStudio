import React, { useState, useEffect, useMemo } from "react";
import { ICONS, Ico, getAchievementTierStyle } from "../components/AchievementVisuals.jsx";
import AchievementTile, { AchievementRing } from "../components/AchievementTile.jsx";
import AchievementDialog from "../components/AchievementDialog.jsx";
import { useAchievementUnlock } from "../components/AchievementUnlockCeremony.jsx";
import { normalizeAchievements } from "../utils/achievementUtils.js";
import { diffNewlyUnlocked } from "../utils/achievementUnlock.js";
import growthHeader from "../assets/luo-xueqian/growth-header-clean.jpg";

// ─── Sub-components ───────────────────────────────────────────────────────────
const SectionHead = ({ icon, title, color = "var(--accent)", right }) => (
  <div className="gx-sec-head">
    <div className="gx-sec-title">
      <Ico d={icon} size={13} col={color} sw={2} />
      <span>{title}</span>
    </div>
    {right}
  </div>
);

// ─── Heatmap cell colors ──────────────────────────────────────────────────────
const heatBg = lvl => [
  "var(--heatmap-level-0)",
  "var(--heatmap-level-1)",
  "var(--heatmap-level-2)",
  "var(--heatmap-level-3)",
  "var(--heatmap-level-4)",
][lvl] || "var(--heatmap-level-0)";

const formatHeatmapDate = (value) => {
  if (!value) return "最近 90 天";
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
};

const getHeatmapSummary = (cell) => {
  if (!cell?.date) {
    return {
      label: "最近 90 天",
      detail: "悬浮到方块上查看每天的学习情况",
      badge: "暂无数据",
      badgeColor: "var(--muted)",
      badgeBg: "var(--neutral-soft-bg)",
    };
  }

  if (cell.count > 0) {
    return {
      label: formatHeatmapDate(cell.date),
      detail: `当天完成 ${cell.count} 题 · ${cell.sessions || 0} 次练习`,
      badge: "已学习",
      badgeColor: "var(--success)",
      badgeBg: "var(--success-soft)",
    };
  }

  return {
    label: formatHeatmapDate(cell.date),
    detail: "当天暂无练习记录",
    badge: "未学习",
    badgeColor: "var(--muted)",
    badgeBg: "var(--neutral-soft-bg)",
  };
};

// ─── Heatmap grid (own hover state so hovering does not re-render the page) ────
const HeatmapGrid = React.memo(function HeatmapGrid({ heatmap }) {
  const [hoveredCell, setHoveredCell] = useState(null);
  const fallbackCell = heatmap[heatmap.length - 1] || { date: "", count: 0, sessions: 0, level: 0 };
  const activeCell = hoveredCell?.date ? hoveredCell : fallbackCell;
  const summary = getHeatmapSummary(activeCell);
  const cells = heatmap.length > 0
    ? heatmap.slice(0, 91)
    : Array.from({ length: 91 }, () => ({ date: "", count: 0, sessions: 0, level: 0 }));
  return (
    <div className="gx-heat">
      <div className="gx-heat-summary">
        <div className="gx-heat-summary-main">
          <div className="gx-heat-label">{summary.label}</div>
          <div className="gx-heat-detail">{summary.detail}</div>
        </div>
        <span className="gx-heat-badge" style={{ color: summary.badgeColor, background: summary.badgeBg }}>{summary.badge}</span>
      </div>

      <div className="gx-heat-grid">
        {cells.map((cell, idx) => {
          const isActive = !!cell.date && activeCell?.date === cell.date;
          return (
            <div
              key={idx}
              title={cell.date ? `${cell.date} · ${cell.count}题 · ${cell.sessions || 0}次练习` : ""}
              className={`gx-heat-cell${isActive ? " is-active" : ""}`}
              style={{ background: heatBg(cell.level) }}
              onMouseEnter={() => setHoveredCell(cell)}
              onMouseLeave={() => setHoveredCell(null)}
            >
              {cell.count > 0 && (<span className="gx-heat-dot" />)}
            </div>
          );
        })}
      </div>

      <div className="gx-heat-legend">
        <div className="gx-heat-legend-scale">
          <span>少</span>
          {[0, 1, 2, 3, 4].map(level => (
            <div key={level} className="gx-heat-legend-dot" style={{ background: heatBg(level) }} />
          ))}
          <span>多</span>
        </div>
        <span className="gx-heat-hint">悬浮查看当天题量与练习次数</span>
      </div>
    </div>
  );
});

// ─── Main ─────────────────────────────────────────────────────────────────────
export default function GrowthCenter({ onOpenAchievements, onStartPractice }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [dailyGoal, setDailyGoal] = useState(50);
  const [selectedAchievementId, setSelectedAchievementId] = useState(null);
  const [detailAchievementId, setDetailAchievementId] = useState(null);
  const { enqueueUnlocks } = useAchievementUnlock();

  useEffect(() => {
    (async () => {
      if (!window.openexam?.db) { setLoading(false); return; }
      try {
        const [growth, goal] = await Promise.all([
          window.openexam.db.getGrowthData(),
          window.openexam.db.getAppSetting?.('daily_goal'),
        ]);
        setData(growth);
        const parsed = Number(goal?.value ?? goal);
        if (Number.isFinite(parsed) && parsed > 0) setDailyGoal(parsed);

        const achievements = normalizeAchievements(growth?.achievements, growth || {});
        const newly = diffNewlyUnlocked(achievements);
        if (newly.length) enqueueUnlocks(newly);
      }
      catch (e) { console.error(e); }
      setLoading(false);
    })();
  }, [enqueueUnlocks]);

  const updateDailyGoal = async (next) => {
    const value = Math.max(5, Math.min(300, Number(next) || 50));
    setDailyGoal(value);
    try { await window.openexam?.db?.setAppSetting?.('daily_goal', String(value)); } catch (e) { console.error(e); }
  };

  const d = data || { streak: 0, today: { total: 0, correct: 0, duration: 0 }, heatmap: [], achievements: [], practiceStats: { accuracy: 0, totalDone: 0, correctCount: 0, wrongCount: 0 }, totalMinutes: 0, level: 1, exp: 0, maxExp: 100, levelTitle: "新手学员" };
  const achievements = useMemo(() => normalizeAchievements(d.achievements, d), [d.achievements, d]);

  const todayPct = useMemo(() => (dailyGoal > 0 ? Math.min(100, Math.round((d.today.total / dailyGoal) * 100)) : 0), [d.today.total, dailyGoal]);
  const unlockedCnt = useMemo(() => achievements.filter(a => a.unlocked).length, [achievements]);
  const studyDays = useMemo(() => d.heatmap.filter(h => h.count > 0).length, [d.heatmap]);
  const expPct = useMemo(() => (d.maxExp > 0 ? Math.round((d.exp / d.maxExp) * 100) : 0), [d.exp, d.maxExp]);
  const todayAccuracy = useMemo(() => (d.today.total > 0 ? Math.round((d.today.correct / d.today.total) * 100) : null), [d.today.total, d.today.correct]);

  const overallGoals = useMemo(() => [
    { label: "入门 · 50题", target: 50, current: d.practiceStats.totalDone },
    { label: "进阶 · 200题", target: 200, current: d.practiceStats.totalDone },
    { label: "熟练 · 500题", target: 500, current: d.practiceStats.totalDone },
    { label: "专家 · 1000题", target: 1000, current: d.practiceStats.totalDone },
  ], [d.practiceStats.totalDone]);

  const achievementPreviewCount = 6;
  const visibleAchievements = useMemo(() => achievements.slice(0, achievementPreviewCount), [achievements]);
  const remainingAchievements = useMemo(() => Math.max(0, achievements.length - achievementPreviewCount), [achievements.length]);
  const selectedAchievement = useMemo(() => achievements.find(a => a.id === selectedAchievementId)
    || achievements.find(a => a.unlocked)
    || achievements[0]
    || null, [achievements, selectedAchievementId]);
  const detailAchievement = useMemo(() => achievements.find(a => a.id === detailAchievementId) || null, [achievements, detailAchievementId]);

  // 所有 Hook 之后再做 loading 早返回，避免不同渲染间 Hook 调用顺序不一致（Rules of Hooks）
  if (loading) return (
    <section className="main-panel" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10, color: "var(--muted)" }}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" style={{ animation: "spin 1s linear infinite" }}>
          <path d="M21 12a9 9 0 11-6.219-8.56"/>
        </svg>
        <span style={{ fontSize: 11 }}>加载成长数据…</span>
      </div>
    </section>
  );

  return (
    <section className="main-panel gx-page">

      {/* ── 手账封面式页头：左侧标题文案 + 右侧完整插画相纸 ── */}
      <header className="gx-hero">
        <div className="gx-hero-copy">
          <span className="gx-eyebrow">我的 › 成长中心</span>
          <div className="gx-title-row">
            <h2 className="gx-title">我的成长</h2>
          </div>
          <p className="gx-sub">把每天的练习攒成一页页成长手账，慢慢就成了了不起的样子。</p>
          <div className="gx-hero-tags">
            <span className="gx-hero-tag"><i className="is-green" />Lv.{d.level} · {d.levelTitle}</span>
            <span className="gx-hero-tag"><i className="is-butter" />{d.streak > 0 ? `连续学习 ${d.streak} 天` : "今天开始攒手账"}</span>
            <span className="gx-hero-tag"><i className="is-sky" />成就 {unlockedCnt}/{achievements.length}</span>
          </div>
        </div>
        <figure className="gx-hero-art">
          <span className="gx-hero-tape gx-hero-tape--l" aria-hidden="true" />
          <span className="gx-hero-tape gx-hero-tape--r" aria-hidden="true" />
          <div className="gx-hero-print">
            <img src={growthHeader} alt="" aria-hidden="true" draggable="false" />
          </div>
          <figcaption>一起把每一天，攒成喜欢的样子。</figcaption>
        </figure>
      </header>

      {/* ── BODY: left sidebar + right panels ── */}
      <div className="gx-body">

        {/* LEFT SIDEBAR — Level, XP, daily stats */}
        <aside className="gx-side">

          {/* Level card */}
          <div className="gx-card gx-level-card is-taped">
            <div className="gx-level-top">
              <div className="gx-level-badge">{d.level}</div>
              <div className="gx-level-meta">
                <div className="gx-level-title">Lv.{d.level} · {d.levelTitle}</div>
                <div className="gx-level-sub">再攒 {Math.max(0, d.maxExp - d.exp)} 经验升级</div>
              </div>
            </div>
            <div className="gx-exp">
              <div className="gx-exp-bar">
                <div className="gx-exp-fill" style={{ width: `${expPct}%` }} />
              </div>
              <div className="gx-exp-row">
                <span>EXP</span>
                <span>{d.exp}/{d.maxExp}</span>
              </div>
            </div>
          </div>

          {/* Today's data */}
          <div className="gx-card">
            <SectionHead icon={ICONS.clock} title="今日数据" color="var(--info)" />
            <div className="gx-rows">
              {[
                { label: "做题量", val: d.today.total, unit: "道", icon: ICONS.book,    color: "var(--accent-strong)" },
                { label: "正确率", val: todayAccuracy !== null ? todayAccuracy + "%" : "--", unit: "", icon: ICONS.correct, color: "var(--success)" },
                { label: "学习时长", val: d.today.duration, unit: "分钟", icon: ICONS.clock,  color: "var(--warning)" },
              ].map((row) => (
                <div key={row.label} className="gx-row">
                  <div className="gx-row-label">
                    <Ico d={row.icon} size={12} col={row.color} sw={2} />
                    <span>{row.label}</span>
                  </div>
                  <span className="gx-row-val" style={{ color: row.color }}>
                    {row.val}<span className="gx-row-unit">{row.unit}</span>
                  </span>
                </div>
              ))}
            </div>

            {/* Today progress bar */}
            <div className="gx-goal">
              <div className="gx-goal-head">
                <span>今日目标</span>
                <span style={{ color: todayPct >= 100 ? "var(--success)" : "var(--accent-strong)", fontWeight: 700 }}>
                  {d.today.total}/{dailyGoal}
                  {todayPct >= 100 && " ✓"}
                </span>
              </div>
              <button type="button" onClick={() => onStartPractice?.()} className="gx-goal-bar" title="去刷题">
                <div className="gx-goal-fill" style={{ width: `${todayPct}%`, background: todayPct >= 100 ? "var(--success)" : "var(--accent)" }} />
              </button>
              <div className="gx-goal-chips">
                {[30, 50, 80, 100].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => updateDailyGoal(n)}
                    className={`gx-goal-chip${dailyGoal === n ? " is-active" : ""}`}
                  >{n}题</button>
                ))}
              </div>
            </div>
          </div>

          {/* Cumulative stats */}
          <div className="gx-card">
            <SectionHead icon={ICONS.chart} title="累计数据" color="var(--success)" />
            <div className="gx-cum-grid">
              {[
                { label: "累计做题", val: d.practiceStats.totalDone, color: "var(--accent-strong)", icon: ICONS.book },
                { label: "正确解答", val: d.practiceStats.correctCount || 0, color: "var(--success)", icon: ICONS.correct },
                { label: "错误累计", val: d.practiceStats.wrongCount  || 0, color: "var(--danger)", icon: ICONS.wrong },
                { label: "学习天数", val: studyDays, color: "var(--warning)", icon: ICONS.days },
              ].map((item) => (
                <div key={item.label} className="gx-cum">
                  <div className="gx-cum-label">
                    <Ico d={item.icon} size={11} col={item.color} sw={2} />
                    <span>{item.label}</span>
                  </div>
                  <span className="gx-cum-val" style={{ color: item.color }}>{item.val.toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        </aside>

        {/* RIGHT: heatmap + achievements + goals */}
        <div className="gx-main">
          <div className="gx-main-grid">

            {/* col 1 — heatmap + stage goals */}
            <div className="gx-col">

              {/* Heatmap */}
              <div className="gx-card">
                <SectionHead icon={ICONS.days} title="学习日历" color="var(--info)"
                  right={<span className="gx-sec-note">近 90 天</span>} />
                <HeatmapGrid heatmap={d.heatmap} />
              </div>

              {/* Stage goals */}
              <div className="gx-card">
                <SectionHead icon={ICONS.target} title="阶段目标" color="var(--warning)" />
                <div className="gx-goals">
                  {overallGoals.map(goal => {
                    const pct  = goal.current >= goal.target ? 100 : goal.current > 0 ? Math.round((goal.current / goal.target) * 100) : 0;
                    const done = goal.current >= goal.target;
                    return (
                      <div key={goal.label} className="gx-goalitem" onClick={() => onStartPractice?.()} style={{ cursor: onStartPractice ? "pointer" : "default" }}>
                        <div className="gx-goalitem-head">
                          <span className={`gx-goalitem-label${done ? " done" : ""}`}>{goal.label}</span>
                          <span className="gx-goalitem-pct" style={{ color: done ? "var(--success)" : "var(--muted)", fontWeight: done ? 700 : 400 }}>
                            {done ? "✓ 完成" : `${pct}%`}
                          </span>
                        </div>
                        <div className="gx-goalitem-bar">
                          <div className="gx-goalitem-fill" style={{ width: `${pct}%`, background: done ? "var(--success)" : "var(--accent)" }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* col 2 — achievements */}
            <div className="gx-col">
              <div className="gx-card">
                <SectionHead icon={ICONS.trophy} title="成就展柜" color="var(--warning)"
                  right={<span className="gx-ach-count">{unlockedCnt}/{achievements.length} 已解锁</span>} />

                {selectedAchievement && (
                  <button
                    type="button"
                    onClick={() => setDetailAchievementId(selectedAchievement.id)}
                    className="gx-ach-featured"
                  >
                    <AchievementRing achievement={selectedAchievement} size={64} compact />
                    <div className="gx-ach-featured-copy">
                      <div className="gx-ach-name">
                        <span>{selectedAchievement.name}</span>
                        <span
                          className="gx-ach-badge"
                          style={{
                            color: selectedAchievement.unlocked ? "var(--success)" : "var(--muted)",
                            background: selectedAchievement.unlocked ? "var(--success-soft)" : "var(--neutral-soft-bg)",
                          }}
                        >{selectedAchievement.unlocked ? "已解锁" : "待解锁"}</span>
                        {selectedAchievement.tier && (() => {
                          const tierStyle = getAchievementTierStyle(selectedAchievement.tier);
                          return (
                            <span className="gx-ach-badge" style={{ color: tierStyle.color, background: tierStyle.bg, border: `1px solid ${tierStyle.border}` }}>{tierStyle.label}</span>
                          );
                        })()}
                      </div>
                      <div className="gx-ach-desc">{selectedAchievement.desc}</div>
                      <div className="gx-ach-prog" style={{ color: selectedAchievement.unlocked ? "var(--success)" : "var(--accent-strong)" }}>{selectedAchievement.progressText}</div>
                    </div>
                  </button>
                )}

                <div className="gx-ach-tiles ach-tile-grid">
                  {visibleAchievements.map((ach, index) => {
                    const isSelected = selectedAchievement?.id === ach.id;
                    return (
                      <AchievementTile
                        key={ach.id}
                        achievement={ach}
                        compact
                        selected={isSelected}
                        showDetail={false}
                        staggerIndex={index}
                        onClick={() => { setSelectedAchievementId(ach.id); setDetailAchievementId(ach.id); }}
                      />
                    );
                  })}

                  {achievements.length === 0 && (
                    <div className="gx-ach-empty">完成练习后成就将自动解锁</div>
                  )}
                </div>

                {remainingAchievements > 0 && (
                  <button type="button" onClick={() => onOpenAchievements?.()} className="gx-ach-more">
                    查看全部成就 · 还有 {remainingAchievements} 项
                  </button>
                )}
              </div>

              {/* AI suggestion：放在成就展柜下方，让三列高度更均衡 */}
              <div className="gx-card gx-ai-card">
                <div className="gx-ai-head">
                  <Ico d={ICONS.ai} size={12} col="var(--accent-strong)" sw={2} />
                  <span>AI 建议</span>
                </div>
                <p className="gx-ai-text">
                  {d.practiceStats.totalDone > 0
                    ? (d.practiceStats.accuracy < 60
                        ? "建议重点复习错题，强化薄弱知识点。"
                        : d.practiceStats.accuracy < 80
                        ? "状态良好，可适当提升练习难度。"
                        : "成绩优秀！建议挑战整套试卷。")
                    : "开始刷题后，AI 将自动生成专属提升计划。"}
                </p>
                <button type="button" onClick={() => onStartPractice?.()} className="gx-link-btn">去练习 →</button>
              </div>
            </div>

          </div>
        </div>
      </div>

      <AchievementDialog achievement={detailAchievement} onClose={() => setDetailAchievementId(null)} />
      <style dangerouslySetInnerHTML={{ __html: `@keyframes spin { to { transform: rotate(360deg); } }` }} />
    </section>
  );
}
