import React, { useEffect, useState } from "react";
import { getRoleSettings, isRoleConfigured } from "../store/aiSettings.js";

const CN = {
  yanyu: "言语理解",
  shuliang: "数量关系",
  panduan: "判断推理",
  ziliao: "资料分析",
  changshi: "常识判断",
  math: "数学",
  english: "英语",
  politics: "政治",
  major: "专业课",
};

const PALETTES = {
  accent: { color: "var(--accent)", bg: "var(--accent-soft-bg)", soft: "var(--accent-soft-bg-strong)", border: "var(--accent-border-soft)" },
  info: { color: "var(--info)", bg: "var(--info-soft)", soft: "var(--info-soft)", border: "var(--info-border)" },
  success: { color: "var(--success)", bg: "var(--success-soft)", soft: "var(--success-soft)", border: "var(--success-border)" },
  warning: { color: "var(--warning)", bg: "var(--warning-soft)", soft: "var(--warning-soft)", border: "var(--warning-border)" },
  danger: { color: "var(--danger)", bg: "var(--danger-soft)", soft: "var(--danger-soft)", border: "var(--danger-border)" },
  neutral: { color: "var(--muted)", bg: "var(--neutral-soft-bg)", soft: "var(--neutral-soft-bg)", border: "var(--line)" },
};

const SPECTRUM = [PALETTES.accent, PALETTES.info, PALETTES.success, PALETTES.warning, PALETTES.danger];

// ─── Mini SVG icons ──────────────────────────────────────────────────────────
const Icon = ({ path, size = 14, color = "currentColor", sw = 1.8, extra }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round">
    {path}
    {extra}
  </svg>
);

const ICONS = {
  bar:    <><path d="M18 20V10M12 20V4M6 20v-6"/></>,
  target: <><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></>,
  pie:    <><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/></>,
  check:  <><polyline points="20 6 9 17 4 12"/></>,
  cross:  <><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6m0-6l6 6"/></>,
  flash:  <><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></>,
  book:   <><path d="M4 19.5A2.5 2.5 0 016.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z"/></>,
  chat:   <><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2v10z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/></>,
  trend:  <><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></>,
  clock:  <><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></>,
};

// ─── Compact category progress bar ───────────────────────────────────────────
function CategoryRow({ name, pct, done, total, color, bg, rank, completion, onPractice }) {
  const rankColors = ["var(--warning)","#8f99ad","#b58b63"];
  return (
    <button type="button" onClick={onPractice} style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", background: "transparent", border: "none", padding: 0, cursor: onPractice ? "pointer" : "default", textAlign: "left" }}>
      <span style={{
        width: 18, height: 18, borderRadius: "50%", flexShrink: 0,
        display: "flex", alignItems: "center", justifyContent: "center",
        fontSize: 10, fontWeight: 800, fontStyle: "italic",
        color: rank < 3 ? rankColors[rank] : "var(--muted)",
      }}>{rank + 1}</span>
      <span style={{ fontSize: 12, fontWeight: 500, width: 62, flexShrink: 0, color: "var(--text)" }}>
        {name}
      </span>
      <div style={{ flex: 1, height: 5, background: "var(--neutral-soft-bg)", borderRadius: 10, overflow: "hidden" }}>
        <div style={{
          width: `${pct}%`, height: "100%",
          background: color,
          borderRadius: 10, transition: "width 0.8s cubic-bezier(0.4,0,0.2,1)"
        }}/>
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 5, flexShrink: 0, minWidth: 110, justifyContent: "flex-end" }}>
        <span style={{ fontSize: 13, fontWeight: 700, fontFamily: "monospace", color }}>{pct}%</span>
        <span style={{ fontSize: 10, color: "var(--muted)", fontFamily: "monospace" }}>{done}/{total} · 完{completion || 0}%</span>
      </div>
    </button>
  );
}

// ─── Stat card ───────────────────────────────────────────────────────────────
function StatCard({ label, value, unit, icon, color, note }) {
  return (
    <div className="stat-metric">
      <div className="stat-metric-top">
        <span>{label}</span>
        <span className="stat-metric-icon" style={{ color }}>
          <Icon path={icon} size={13} color={color} sw={2} />
        </span>
      </div>
      <div className="stat-metric-value">
        <strong>{value}</strong>
        {unit && <span>{unit}</span>}
      </div>
      {note && <span className="stat-metric-note" style={{ color }}>{note}</span>}
    </div>
  );
}

// ─── Donut mini chart ────────────────────────────────────────────────────────
function DonutRing({ pct, size = 72, stroke = 7, color = "var(--accent)", track = "var(--neutral-soft-bg)", label }) {
  const R = (size - stroke) / 2;
  const circ = 2 * Math.PI * R;
  const dash = circ * (pct / 100);
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
      <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
        <circle cx={size/2} cy={size/2} r={R} fill="none"
          stroke={track} strokeWidth={stroke}/>
        <circle cx={size/2} cy={size/2} r={R} fill="none"
          stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={`${dash} ${circ}`}
          style={{ transition: "stroke-dasharray 1s cubic-bezier(0.4,0,0.2,1)" }}/>
      </svg>
      <span style={{ fontSize: 10, color: "var(--muted)", fontWeight: 500, marginTop: -2 }}>{label}</span>
    </div>
  );
}

// ─── Section header ───────────────────────────────────────────────────────────
function SectionHead({ icon, title, iconColor = "var(--accent)", iconBg = "var(--accent-soft-bg)", action }) {
  return (
    <div style={{
      display: "flex", alignItems: "center", justifyContent: "space-between",
      paddingBottom: 10, borderBottom: "1px solid var(--line)", marginBottom: 4,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
        <div style={{
          width: 22, height: 22, borderRadius: 6, background: "transparent",
          display: "grid", placeItems: "center", color: iconColor, flexShrink: 0,
        }}>
          <Icon path={icon} size={12} color={iconColor} sw={2} />
        </div>
        <h3 style={{ fontSize: 13, fontWeight: 600, margin: 0, color: "var(--text)" }}>{title}</h3>
      </div>
      {action}
    </div>
  );
}

// ─── Horizontal stacked bar (correct vs wrong) ───────────────────────────────
function StackedBar({ correct, wrong, total }) {
  const pctC = total > 0 ? (correct / total) * 100 : 0;
  const pctW = total > 0 ? (wrong / total) * 100 : 0;
  return (
    <div>
      <div style={{ display: "flex", height: 8, borderRadius: 8, overflow: "hidden", gap: 2 }}>
        <div style={{ width: `${pctC}%`, background: "var(--success)", borderRadius: "8px 0 0 8px", transition: "width 0.8s ease" }}/>
        <div style={{ width: `${pctW}%`, background: "var(--danger)", borderRadius: "0 8px 8px 0", transition: "width 0.8s ease" }}/>
        <div style={{ flex: 1, background: "var(--neutral-soft-bg)" }}/>
      </div>
      <div style={{ display: "flex", gap: 16, marginTop: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          <span style={{ width: 7, height: 7, borderRadius: 2, background: "var(--success)", flexShrink: 0 }}/>
          <span style={{ fontSize: 11, color: "var(--muted)" }}>正确 <b style={{ color: "var(--text)" }}>{correct}</b></span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          <span style={{ width: 7, height: 7, borderRadius: 2, background: "var(--danger)", flexShrink: 0 }}/>
          <span style={{ fontSize: 11, color: "var(--muted)" }}>错误 <b style={{ color: "var(--text)" }}>{wrong}</b></span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          <span style={{ width: 7, height: 7, borderRadius: 2, background: "var(--neutral-soft-bg)", flexShrink: 0 }}/>
          <span style={{ fontSize: 11, color: "var(--muted)" }}>未做 <b style={{ color: "var(--text)" }}>{Math.max(0, total - correct - wrong)}</b></span>
        </div>
      </div>
    </div>
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────
export default function Analytics({ onOpenSettings, onStartRecommend, onStartPractice }) {
  const [stats, setStats] = useState({
    totalQuestions: 0, totalDone: 0, accuracy: 0,
    wrongCount: 0, correctCount: 0,
  });
  const [categories, setCategories] = useState([]);
  const [recommend, setRecommend] = useState([]);
  const [englishStats, setEnglishStats] = useState(null);
  const [englishCategories, setEnglishCategories] = useState(null);
  const [diagnosis, setDiagnosis] = useState("");
  const [diagnosisLoading, setDiagnosisLoading] = useState(false);
  const [diagnosisError, setDiagnosisError] = useState("");

  useEffect(() => {
    (async () => {
      if (!window.openexam?.db) return;
      try {
        const [s, c, r] = await Promise.all([
          window.openexam.db.getPracticeStats(),
          window.openexam.db.getCategoryStats(),
          window.openexam.db.getSmartRecommend?.({ limit: 4 }) || Promise.resolve([]),
        ]);
        setStats(s);
        setCategories(c);
        setRecommend(Array.isArray(r) ? r : []);
      } catch (e) { console.error(e); }
      // 英语学习插件独立数据域：插件未启用时接口不存在，静默跳过。
      try {
        const [es, ec] = await Promise.all([
          window.openexam?.translationReview?.getStats?.() || Promise.resolve(null),
          window.openexam?.translationReview?.getCategoryStats?.() || Promise.resolve(null),
        ]);
        if (es && typeof es === "object") setEnglishStats(es);
        if (ec && typeof ec === "object") setEnglishCategories(ec);
      } catch (e) { /* 英语插件未启用，忽略 */ }
    })();
  }, []);

  const totalPossible  = categories.reduce((sum, c) => sum + c.total, 0);
  const totalDone      = categories.reduce((sum, c) => sum + (c.done || 0), 0);
  const completionRate = totalPossible > 0 ? Math.round((totalDone / totalPossible) * 100) : 0;
  const unanswered     = Math.max(0, totalPossible - stats.correctCount - stats.wrongCount);

  // —— 英语词库复习（来自英语学习插件独立库）——
  const ENGLISH_CAT_LABELS = { new: "生词", rare: "生僻", writing: "写作", phrase: "短语" };
  const hasEnglish = Boolean(englishStats && englishStats.total > 0);
  const englishAccuracy = englishStats && englishStats.accuracy !== null && englishStats.accuracy !== undefined
    ? englishStats.accuracy
    : null;

  const radarData = categories
    .map((c, i) => {
      const mastery = (typeof c.accuracy === 'number' && c.answered > 0)
        ? c.accuracy
        : (c.total > 0 ? Math.round(((c.done || 0) / c.total) * 100) : 0);
      return {
        name: c.label || CN[c.category] || c.category,
        category: c.category,
        pct: mastery,
        completion: c.total > 0 ? Math.round(((c.done || 0) / c.total) * 100) : 0,
        total: c.total,
        done: c.done || 0,
        accuracy: c.accuracy || 0,
        answered: c.answered || 0,
        ...SPECTRUM[i % SPECTRUM.length],
      };
    })
    .sort((a, b) => a.pct - b.pct);

  /* ──── Card data arrays ──── */
  const summaryCards = [
    { label: "题库总量",   value: totalPossible.toLocaleString(), unit: "道", icon: ICONS.book,  ...PALETTES.accent },
    { label: "已练习量",   value: totalDone.toLocaleString(),     unit: "道", icon: ICONS.flash, note: `完成度 ${completionRate}%`, ...PALETTES.info },
    { label: "综合正确率", value: `${stats.accuracy}`,            unit: "%",  icon: ICONS.check, note: `正确 ${stats.correctCount} 道`, ...PALETTES.success },
    { label: "待攻克题目", value: stats.wrongCount.toLocaleString(), unit: "道", icon: ICONS.cross, note: "错误 / 跳过", ...PALETTES.danger },
  ];
  const aiReady = isRoleConfigured("assistant") && Boolean(window.openexam?.ai);

  const handleGenerateDiagnosis = async () => {
    if (!aiReady) {
      onOpenSettings?.();
      return;
    }

    const weakest = [...radarData].sort((a, b) => a.pct - b.pct).slice(0, 2);
    const prompt = [
      "请基于以下学习数据，生成一份简短可执行的诊断报告。",
      `题库总量: ${totalPossible}`,
      `已练习: ${totalDone}`,
      `综合正确率: ${stats.accuracy}%`,
      `错误/跳过: ${stats.wrongCount}`,
      `未练习: ${unanswered}`,
      `薄弱分类: ${weakest.map((item) => `${item.name}(${item.pct}%)`).join("、") || "暂无"}`,
      ...(hasEnglish ? [
        `英语词库: 共 ${englishStats.total} 张，新词 ${englishStats.newCount || 0}，到期 ${englishStats.dueCount || 0}，今日复习 ${englishStats.reviewedToday || 0}${englishAccuracy === null ? "" : `（正确率 ${englishAccuracy}%）`}，错词 ${englishStats.wrongCount || 0}`,
      ] : []),
      "请按以下结构输出：",
      "1. 现状判断（1-2句）",
      "2. 关键问题（最多3条）",
      "3. 7天可执行计划（每天1行）",
      "4. 明日优先任务（3条）",
    ].join("\n");

    setDiagnosisLoading(true);
    setDiagnosisError("");
    try {
      const settings = getRoleSettings("assistant");
      const result = await window.openexam.ai.chat(settings, [{ role: "user", content: prompt }]);
      if (result?.success && result.content) {
        setDiagnosis(result.content.trim());
      } else {
        setDiagnosisError(result?.error || "诊断生成失败");
      }
    } catch (error) {
      setDiagnosisError(error.message || "诊断生成失败");
    } finally {
      setDiagnosisLoading(false);
    }
  };

  return (
    <section className="main-panel analytics-page">
      {/* ── Page Header ── */}
      <header className="analytics-head">
        <div className="analytics-head-left">
          <div className="analytics-crumb">我的 › 分析报告</div>
          <div className="analytics-title-row">
            <div className="analytics-mark">
              <Icon path={ICONS.bar} size={14} color="#fff" sw={2} />
            </div>
            <h2 className="page-heading">分析报告</h2>
          </div>
        </div>

        {/* Header stats pills */}
        <div className="analytics-pills">
          {[
            { label: "总进度", val: `${completionRate}%`, color: "var(--accent)", bg: "var(--accent-soft-bg)", border: "var(--accent-border-soft)" },
            { label: "正确率", val: `${stats.accuracy}%`, color: "var(--success)", bg: "var(--success-soft)", border: "var(--success-border)" },
          ].map(p => (
            <div key={p.label} style={{
              display: "flex", alignItems: "center", gap: 6,
              background: p.bg, borderRadius: 20, padding: "5px 12px",
              border: `1px solid ${p.border || 'var(--line)'}`,
            }}>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>{p.label}</span>
              <span style={{ fontSize: 13, fontWeight: 700, color: p.color, fontFamily: "monospace" }}>{p.val}</span>
            </div>
          ))}
        </div>
      </header>

      {/* ── Body ── */}
      <div className="analytics-body">

        {/* Row 1 — 4 summary stat cards */}
        <div className="analytics-summary-grid">
          {summaryCards.map(c => (
            <StatCard key={c.label} {...c} />
          ))}
        </div>

        {/* Row 1b — 英语词库复习（插件数据域） */}
        {hasEnglish && (
          <div>
            <SectionHead icon={ICONS.book} title="英语词库复习" iconColor="var(--info)" iconBg="var(--info-soft)"
              action={<span style={{ fontSize: 11, color: "var(--muted)" }}>{englishStats.deckCount || 0} 个词库 · 共 {englishStats.total} 张卡片</span>}
            />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--sp-3)", marginTop: 12 }}>
              <StatCard label="词条总量" value={(englishStats.total || 0).toLocaleString()} unit="张" icon={ICONS.book} {...PALETTES.accent} />
              <StatCard label="今日复习" value={(englishStats.reviewedToday || 0).toLocaleString()} unit="张" icon={ICONS.flash} note={`正确 ${englishStats.correctToday || 0} 张`} {...PALETTES.info} />
              <StatCard label="今日正确率" value={englishAccuracy === null ? "—" : englishAccuracy} unit={englishAccuracy === null ? "" : "%"} icon={ICONS.check} {...PALETTES.success} />
              <StatCard label="到期待复习" value={(englishStats.dueCount || 0).toLocaleString()} unit="张" icon={ICONS.clock} note={`新词 ${englishStats.newCount || 0}`} {...PALETTES.warning} />
              <StatCard label="英语错词" value={(englishStats.wrongCount || 0).toLocaleString()} unit="张" icon={ICONS.cross} note={`星标 ${englishStats.starredCount || 0}`} {...PALETTES.danger} />
            </div>
            {englishCategories && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                {Object.entries(ENGLISH_CAT_LABELS).map(([k, label]) => (
                  <span key={k} style={{ fontSize: 11, color: "var(--muted)", background: "var(--neutral-soft-bg)", borderRadius: 12, padding: "3px 10px" }}>
                    {label} <b style={{ color: "var(--text)" }}>{englishCategories[k] || 0}</b>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {recommend.length > 0 && (
          <div className="home-recommend analytics-recommend">
            <div className="home-recommend-head">
              <strong>今日推荐</strong>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>正确率优先</span>
            </div>
            <div className="home-recommend-list">
              {recommend.map((item) => (
                <button
                  key={item.id || item.title}
                  type="button"
                  className="home-recommend-item"
                  onClick={() => onStartRecommend?.(item)}
                >
                  <span className="home-recommend-title">{item.title}</span>
                  <span className="home-recommend-desc">{item.reason}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Row 2 — two-column layout */}
        <div className="analytics-columns">

          {/* LEFT: category mastery */}
          <div className="analytics-left">
            <SectionHead icon={ICONS.target} title="知识板块掌握度（按正确率）" iconColor="var(--accent)" iconBg="var(--accent-soft-bg)"
              action={<span style={{ fontSize: 11, color: "var(--muted)" }}>完成度仅作参考</span>}
            />

            {radarData.length === 0 ? (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", flex: 1, gap: 8, padding: "60px 0", opacity: 0.45 }}>
                <Icon path={ICONS.bar} size={28} color="var(--muted)" sw={1.3} />
                <span style={{ fontSize: 12, color: "var(--muted)" }}>开始练习后将显示各板块掌握情况</span>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {radarData.map((d, idx) => (
                  <CategoryRow key={d.name} rank={idx} {...d} onPractice={() => onStartPractice?.(d.category)} />
                ))}
              </div>
            )}

            {/* Stacked answer distribution */}
            <div style={{ marginTop: 8 }}>
              <SectionHead icon={ICONS.trend} title="答题分布总览" iconColor="var(--info)" iconBg="var(--info-soft)" />
              <div style={{ marginTop: 12 }}>
                <StackedBar
                  correct={stats.correctCount}
                  wrong={stats.wrongCount}
                  total={totalPossible}
                />
              </div>
            </div>
          </div>

          {/* RIGHT: ring charts + AI terminal */}
          <div className="analytics-right">

            {/* Donut trio */}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <SectionHead icon={ICONS.pie} title="核心指标" iconColor="var(--warning)" iconBg="var(--warning-soft)" />
              <div className="analytics-donut-trio">
                {[
                  { pct: completionRate,   color: "var(--accent)", track: "var(--accent-soft-bg)", label: "完成度" },
                  { pct: stats.accuracy,   color: "var(--success)", track: "var(--success-soft)", label: "正确率" },
                  { pct: totalPossible > 0 ? Math.round((stats.wrongCount / totalPossible) * 100) : 0,
                    color: "var(--danger)", track: "var(--danger-soft)", label: "错误率" },
                ].map(r => (
                  <div key={r.label} className="analytics-donut">
                    <div style={{ position: "relative" }}>
                      <DonutRing pct={r.pct} size={68} stroke={6} color={r.color} track={r.track} label="" />
                      <div className="analytics-donut-value">
                        <span style={{ fontSize: 13, fontWeight: 700, color: r.color }}>{r.pct}%</span>
                      </div>
                    </div>
                    <span style={{ fontSize: 11, color: "var(--muted)", textAlign: "center" }}>{r.label}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Stats breakdown */}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <SectionHead icon={ICONS.flash} title="答题明细" iconColor="var(--success)" iconBg="var(--success-soft)" />
              <div className="analytics-breakdown">
                {[
                  { label: "正确解答", val: stats.correctCount, unit: "道", color: "var(--success)", icon: ICONS.check },
                  { label: "错误 / 跳过", val: stats.wrongCount, unit: "道", color: "var(--danger)", icon: ICONS.cross },
                  { label: "尚未练习", val: unanswered, unit: "道", color: "var(--muted)", icon: ICONS.clock },
                  { label: "总做题量", val: stats.totalDone, unit: "道", color: "var(--accent)", icon: ICONS.trend, bold: true },
                ].map((row) => (
                  <div key={row.label} className="analytics-breakdown-row">
                    <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                      <div style={{ color: row.color, opacity: 0.8, display: "flex" }}>
                        <Icon path={row.icon} size={13} color={row.color} sw={2} />
                      </div>
                      <span style={{ fontSize: 12, color: "var(--muted)" }}>{row.label}</span>
                    </div>
                    <span
                      className="analytics-number"
                      style={{
                        fontSize: row.bold ? 14 : 13,
                        fontWeight: row.bold ? 700 : 600,
                        color: row.color,
                      }}
                    >
                      {row.val.toLocaleString()}<span style={{ fontSize: 10, fontWeight: 400, marginLeft: 2, color: "var(--muted)" }}>{row.unit}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* AI terminal */}
            <div className="analytics-terminal">
              <SectionHead icon={ICONS.chat} title="AI 智能诊断" iconColor="var(--category-shuliang)" iconBg="var(--neutral-soft-bg)" />
              <div className="analytics-terminal-output">
                {diagnosisLoading ? (
                  <div style={{ opacity: 0.85 }}>
                    <span style={{ color: "var(--accent)", fontWeight: 600 }}>[SYSTEM]</span> 正在生成诊断...
                  </div>
                ) : diagnosis ? (
                  <div style={{ whiteSpace: "pre-wrap", color: "var(--text)", lineHeight: 1.7 }}>{diagnosis}</div>
                ) : diagnosisError ? (
                  <div style={{ color: "var(--danger)", lineHeight: 1.7 }}>
                    <span style={{ color: "var(--accent)", fontWeight: 600 }}>[ERROR]</span> {diagnosisError}
                  </div>
                ) : (
                  <div style={{ opacity: 0.7 }}>
                    &gt; 点击下方按钮生成个性化学习诊断。<br/>
                    &gt; 已接入当前统计与分类掌握度。
                  </div>
                )}
                <div className="analytics-diagnosis-cta" onClick={handleGenerateDiagnosis}>
                  <Icon path={<path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0zM12 9v4M12 17h.01"/>} size={11} color="var(--accent)" sw={2} />
                  {aiReady ? (diagnosis ? "重新生成诊断" : "生成智能诊断") : "前往设置 / Settings"}
                </div>
              </div>
            </div>

          </div>
        </div>
      </div>
    </section>
  );
}
