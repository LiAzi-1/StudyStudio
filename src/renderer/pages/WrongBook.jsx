import React, { useEffect, useMemo, useRef, useState } from "react";
import RichQuestionContent, { mathToPlainText } from "../components/RichQuestionContent.jsx";
import WrongQuestionEditor from "../components/WrongQuestionEditor.jsx";
import QuestionAnswerPanel from "../components/QuestionAnswerPanel.jsx";
import { useDialog } from "../components/DialogProvider.jsx";
import {
  categoryOfSubjectKey,
  moduleLabelOf,
  moduleOptionsForSubject,
  subjectKeyOf,
} from "../utils/subjectModules.js";

const CN = { math: "数学", english: "英语", politics: "政治", major: "专业课" };
const FILTERS = [{ key: "due", label: "待复习" }, { key: "all", label: "全部" }, { key: "learning", label: "熟悉中" }, { key: "mastered", label: "已掌握" }];
const SOURCE_FILTERS = [
  { key: "all", label: "全部来源" },
  { key: "platform", label: "平台练习" },
  { key: "manual", label: "手动录入" },
  { key: "upload", label: "图片上传" },
];
const SOURCE_META = {
  platform: { label: "平台练习", color: "var(--info)" },
  manual: { label: "手动录入", color: "var(--accent)" },
  upload: { label: "图片上传", color: "var(--warning)" },
};
const STAGES = [
  { name: "新错题", color: "var(--danger)" },
  { name: "1天复习", color: "var(--warning)" },
  { name: "2天复习", color: "var(--info)" },
  { name: "4天复习", color: "var(--accent)" },
  { name: "7天复习", color: "var(--info)" },
  { name: "15天巩固", color: "var(--accent)" },
  { name: "30天掌握", color: "var(--success)" },
];
const TYPE_LABELS = {
  single: "单选题",
  multiple: "多选题",
  judge: "判断题",
  fill: "填空题",
  subjective: "主观题",
};
const SUBJECTIVE_TYPES = ["subjective", "essay", "short_answer", "short-answer", "writing", "论述", "简答"];
const PRESET_ORDER = { math: 0, english: 1, politics: 2, major: 3 };
const CAT_COLORS = {
  math: { color: "var(--accent)", bg: "var(--accent-soft-bg)", border: "var(--accent-border-soft)" },
  english: { color: "var(--info)", bg: "var(--info-soft)", border: "var(--info-border)" },
  politics: { color: "var(--success)", bg: "var(--success-soft)", border: "var(--success-border)" },
  major: { color: "var(--warning)", bg: "var(--warning-soft)", border: "var(--warning-border)" },
  default: { color: "var(--accent)", bg: "var(--accent-soft-bg)", border: "var(--accent-border-soft)" },
};

const parseTime = (value) => value ? new Date(String(value).replace(" ", "T") + "Z") : null;
const formatTime = (value, due) => {
  const date = parseTime(value); if (!date) return "立即复习";
  const diff = Math.round((date.getTime() - Date.now()) / 3600000);
  if (due || diff <= 0) return "现在可复习";
  if (diff < 24) return `${diff} 小时后`;
  const days = Math.round(diff / 24); return `${days} 天后`;
};
const formatShort = (value) => {
  const date = parseTime(value); if (!date) return "刚刚";
  const diff = Date.now() - date.getTime();
  if (diff < 3600000) return `${Math.max(1, Math.floor(diff / 60000))} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)} 天前`;
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
};
const stageMeta = (stage = 0) => STAGES[Math.max(0, Math.min(stage, STAGES.length - 1))];
const sortByUrgency = (a, b) => (Number(b.is_due) - Number(a.is_due)) || ((parseTime(a.next_review_at)?.getTime() || 0) - (parseTime(b.next_review_at)?.getTime() || 0)) || ((parseTime(b.added_at)?.getTime() || 0) - (parseTime(a.added_at)?.getTime() || 0));
const isMasteredItem = (item) => (item.review_stage || 0) >= STAGES.length - 1 && !item.is_due;
const isSubjectiveType = (type) => SUBJECTIVE_TYPES.includes(String(type || "").toLowerCase());
const typeLabel = (type) => TYPE_LABELS[type] || "题目";

const normalizeOptions = (options) => Array.isArray(options) ? options.map((opt) => ({
  key: String(opt?.key || ""),
  content: String(opt?.content || ""),
})).filter((opt) => opt.key) : [];

const matchKeyword = (item, keyword) => {
  if (!keyword) return true;
  const haystack = [
    item.content, item.content_html, item.answer, item.correct_answer,
    item.category, item.sub_category, item.source_label, item.reason, item.note,
  ].map((part) => String(part || "")).join(" ").toLowerCase();
  return haystack.includes(keyword.toLowerCase());
};

const questionPreview = (item) => {
  const text = mathToPlainText(item.content_html || item.content).trim();
  if (text) return text.length > 46 ? `${text.slice(0, 46)}...` : text;
  const images = Array.isArray(item.images) ? item.images : [];
  return images.length ? `图片题 · ${images.length} 张图` : "无题干";
};

/** 错题出处：只展示已有信息，手动录入 / 图片上传明确标「手动添加」 */
const sourceLine = (item) => {
  const sourceLabel = String(item.source_label || "").trim();
  // AI 添加的来源里已经写了「AI 添加 · 学科 · 对话」，不要再套一层「手动添加」
  if (sourceLabel.startsWith("AI 添加") || sourceLabel.startsWith("AI 助教录入")) return sourceLabel;
  if (item.source_type === "manual" || item.source_type === "upload") {
    return sourceLabel ? `手动添加 · ${sourceLabel}` : "手动添加";
  }
  const paperTitle = String(item.paper_title || "").trim();
  if (paperTitle && sourceLabel && sourceLabel !== paperTitle) return `${paperTitle} · ${sourceLabel}`;
  return paperTitle || sourceLabel || "未关联试卷";
};

const toAnswerKeys = (value) => {
  if (Array.isArray(value)) return value.map((entry) => String(entry || "").trim().toUpperCase()).filter(Boolean);
  const raw = String(value || "").trim().toUpperCase();
  if (!raw) return [];
  if (/^[A-H]+$/.test(raw)) return raw.split("");
  return raw.split(/[,，、;；\s|/]+/).filter(Boolean);
};

/** 学科归属：优先 papers.subject_id → subjects，其次错题快照分类 */
const resolveSubjectInfo = (item, subjectById, subjectByCategoryKey) => {
  const paperSubject = item.paper_subject_id ? subjectById.get(item.paper_subject_id) : null;
  if (paperSubject?.categoryKey) {
    return {
      key: `cat:${paperSubject.categoryKey}`,
      name: paperSubject.name || CN[paperSubject.categoryKey] || paperSubject.categoryKey,
      order: PRESET_ORDER[paperSubject.categoryKey] ?? 10,
    };
  }
  if (paperSubject) {
    return { key: `subject:${paperSubject.id}`, name: paperSubject.name || "自建科目", order: 10 };
  }

  const category = String(item.category || "").trim();
  if (category.startsWith("subject:")) {
    const subject = subjectById.get(category.slice(8));
    return { key: category, name: subject?.name || "自建科目", order: 10 };
  }
  if (category && category.toLowerCase() !== "general") {
    const subject = subjectByCategoryKey.get(category);
    return {
      key: `cat:${category}`,
      name: subject?.name || CN[category] || category,
      order: PRESET_ORDER[category] ?? 20,
    };
  }
  return { key: "__uncategorized__", name: "未分类", order: 99 };
};

const buildSubjectGroups = (items, subjectById, subjectByCategoryKey) => {
  const groups = new Map();
  items.forEach((item) => {
    const info = resolveSubjectInfo(item, subjectById, subjectByCategoryKey);
    if (!groups.has(info.key)) {
      groups.set(info.key, { ...info, items: [], due: 0, mastered: 0 });
    }
    const group = groups.get(info.key);
    group.items.push(item);
    if (item.is_due) group.due += 1;
    if (isMasteredItem(item)) group.mastered += 1;
  });
  return [...groups.values()].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "zh-CN"));
};

const moduleKeyOf = (item) => {
  const raw = String(item.sub_category || "").trim();
  return !raw || raw.toLowerCase() === "general" ? "__uncategorized__" : raw;
};

export default function WrongBook({ onRedo, onAskAI, onOpenEnglishWrong }) {
  const { confirm: showConfirm, toast: showToast } = useDialog();
  const [list, setList] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [englishWrong, setEnglishWrong] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("due");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [keyword, setKeyword] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [activeSubjectKey, setActiveSubjectKey] = useState("");
  const [activeModuleKey, setActiveModuleKey] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [showAnswer, setShowAnswer] = useState(false);
  const detailRef = useRef(null);

  const loadList = async () => {
    if (!window.openexam?.db?.getWrongQuestions) return setLoading(false);
    setLoading(true); setError("");
    try {
      const [rows, subjectList] = await Promise.all([
        window.openexam.db.getWrongQuestions(),
        window.openexam?.subject?.list ? window.openexam.subject.list() : Promise.resolve([]),
      ]);
      setList((rows || []).sort(sortByUrgency));
      setSubjects(Array.isArray(subjectList) ? subjectList : []);
    } catch (e) {
      setError(e.message || "错题读取失败");
    }
    setLoading(false);
  };
  useEffect(() => { loadList(); }, []);

  // 英语学习插件错词本：插件未启用时接口不存在，静默跳过，不影响主错题本。
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const rows = await window.openexam?.translationReview?.getWrongBook?.();
        if (alive) setEnglishWrong(Array.isArray(rows) ? rows : []);
      } catch { /* 英语插件未启用 */ }
    })();
    return () => { alive = false; };
  }, []);

  const subjectById = useMemo(() => new Map(subjects.map((subject) => [subject.id, subject])), [subjects]);
  const subjectByCategoryKey = useMemo(() => {
    const map = new Map();
    subjects.forEach((subject) => {
      if (subject.categoryKey) map.set(subject.categoryKey, subject);
    });
    return map;
  }, [subjects]);

  const allSubjectGroups = useMemo(
    () => buildSubjectGroups(list, subjectById, subjectByCategoryKey),
    [list, subjectById, subjectByCategoryKey],
  );

  const stats = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const weakest = [...allSubjectGroups].sort((a, b) => b.items.length - a.items.length)[0];
    return {
      due: list.filter((item) => item.is_due).length,
      today: list.filter((item) => String(item.added_at || "").startsWith(today)).length,
      mastered: list.filter(isMasteredItem).length,
      weakest: weakest?.name || "暂无",
    };
  }, [list, allSubjectGroups]);

  const subjectChoices = useMemo(() => {
    const map = new Map();
    subjects.forEach((subject) => {
      const key = subjectKeyOf(subject);
      if (!key) return;
      map.set(key, {
        key,
        name: subject.name || CN[subject.categoryKey] || "自建科目",
        subject,
      });
    });
    // 兜底：即使预置科目记录暂未加载，也允许把错题归到四个标准学科
    Object.entries(CN).forEach(([categoryKey, name]) => {
      const key = `cat:${categoryKey}`;
      if (!map.has(key)) map.set(key, { key, name, subject: { categoryKey, name } });
    });
    return [...map.values()].sort((a, b) => {
      const orderA = PRESET_ORDER[a.subject?.categoryKey] ?? 10;
      const orderB = PRESET_ORDER[b.subject?.categoryKey] ?? 10;
      return orderA - orderB || a.name.localeCompare(b.name, "zh-CN");
    });
  }, [subjects]);

  const moduleOptionsBySubjectKey = useMemo(() => {
    const grouped = new Map(allSubjectGroups.map((group) => [group.key, group]));
    const map = new Map();
    subjectChoices.forEach((choice) => {
      const extraValues = (grouped.get(choice.key)?.items || []).map((item) => item.sub_category);
      map.set(choice.key, moduleOptionsForSubject(choice.subject, extraValues));
    });
    return map;
  }, [subjectChoices, allSubjectGroups]);

  const filtered = useMemo(() => list.filter((item) => {
    const stageOk = filter === "all"
      || (filter === "due" && item.is_due)
      || (filter === "learning" && !item.is_due && (item.review_stage || 0) < STAGES.length - 1)
      || (filter === "mastered" && !item.is_due && (item.review_stage || 0) >= STAGES.length - 1);
    const sourceOk = sourceFilter === "all" || (item.source_type || "platform") === sourceFilter;
    return stageOk && sourceOk && matchKeyword(item, keyword.trim());
  }).sort(sortByUrgency), [list, filter, sourceFilter, keyword]);

  const subjectGroups = useMemo(
    () => buildSubjectGroups(filtered, subjectById, subjectByCategoryKey),
    [filtered, subjectById, subjectByCategoryKey],
  );

  const activeSubject = activeSubjectKey ? subjectGroups.find((group) => group.key === activeSubjectKey) || null : null;

  const moduleGroups = useMemo(() => {
    if (!activeSubject) return [];
    const groups = new Map();
    activeSubject.items.forEach((item) => {
      const key = moduleKeyOf(item);
      if (!groups.has(key)) groups.set(key, { key, label: moduleLabelOf(key), items: [] });
      groups.get(key).items.push(item);
    });
    return [...groups.values()].sort((a, b) => {
      if (a.key === "__uncategorized__") return 1;
      if (b.key === "__uncategorized__") return -1;
      return a.label.localeCompare(b.label, "zh-CN");
    });
  }, [activeSubject]);

  const activeModule = moduleGroups.find((group) => group.key === activeModuleKey) || moduleGroups[0] || null;
  const currentQuestions = activeModule?.items || [];
  const selectedItem = currentQuestions.find((item) => item.id === selectedId) || currentQuestions[0] || null;
  const selectedIndex = selectedItem ? currentQuestions.findIndex((item) => item.id === selectedItem.id) : -1;

  useEffect(() => {
    setSelectedId("");
    setShowAnswer(false);
  }, [filter, sourceFilter, keyword]);

  useEffect(() => {
    if (selectedId) detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selectedId]);

  const startRedo = (sourceList, filterOverride) => {
    if (typeof onRedo !== "function") return;
    const source = Array.isArray(sourceList) && sourceList.length
      ? sourceList
      : (filtered.length ? filtered : list);
    const nextFilter = filterOverride || filter;
    const seen = new Set();
    const questions = source.map((item, index) => {
      const id = String(item.question_id || item.id || `wrong_redo_${index}`);
      if (seen.has(id)) return null;
      seen.add(id);
      return {
        id,
        type: item.type || "single",
        category: item.category || "",
        sub_category: item.sub_category || "",
        content: item.content || "",
        content_html: item.content_html || "",
        options: normalizeOptions(item.options),
        answer: item.answer || item.correct_answer || "",
        analysis: item.analysis || "",
        analysis_html: item.analysis_html || "",
        paper_id: item.paper_id || null,
      };
    }).filter((item) => item && item.content && item.answer && item.options.length > 0);

    if (!questions.length) {
      setError("当前筛选下没有可重做的完整题目（图片题可点开对照复习）");
      return;
    }
    onRedo(questions, { filter: nextFilter, count: questions.length });
  };
  const focusDue = () => {
    setFilter("due");
    const dueItems = list.filter((item) => item.is_due);
    if (dueItems.length) {
      startRedo(dueItems, "due");
      return;
    }
    const first = list.find((item) => item.is_due);
    if (first) setSelectedId(first.id);
  };
  const updateReview = async (item, outcome) => {
    if (!window.openexam?.db?.reviewWrongQuestion) return;
    const key = `${item.id}:${outcome}`; setBusyId(key); setError("");
    try {
      const updated = await window.openexam.db.reviewWrongQuestion({ id: item.id, outcome });
      setList((prev) => prev.map((row) => row.id === updated.id ? updated : row).sort(sortByUrgency));
      setSelectedId(updated.id);
    } catch (e) { setError(e.message || "复习状态更新失败"); }
    setBusyId("");
  };

  // 主动加入今日复习：只把到期时间提前，不改原来的阶梯进度
  const addToTodayReview = async (item) => {
    if (!window.openexam?.review?.addToday) return;
    setBusyId(`${item.id}:add`); setError("");
    try {
      const updated = await window.openexam.review.addToday(item.id);
      setList((prev) => prev.map((row) => row.id === updated.id ? updated : row).sort(sortByUrgency));
      showToast?.({ title: "今日复习", message: "已加入今日复习队列", tone: "success" });
    } catch (e) { setError(e.message || "加入今日复习失败"); }
    setBusyId("");
  };

  // 补救无分类错题：只改学科 / 知识模块，不动题干、答案和复习进度
  const assignTaxonomy = async (item, subjectKey, subCategory) => {
    if (!window.openexam?.db?.updateWrongQuestionTaxonomy) return;
    setBusyId(`${item.id}:taxonomy`); setError("");
    try {
      const updated = await window.openexam.db.updateWrongQuestionTaxonomy({
        id: item.id,
        category: categoryOfSubjectKey(subjectKey),
        subCategory: String(subCategory || "").trim(),
      });
      setList((prev) => prev.map((row) => row.id === updated.id ? updated : row).sort(sortByUrgency));
      setActiveSubjectKey(subjectKey);
      setActiveModuleKey(updated.sub_category || "__uncategorized__");
      setSelectedId(updated.id);
      showToast?.({
        title: "错题归类",
        message: updated.sub_category ? "已归入所选学科和知识模块" : "已归入所选学科，知识模块仍为未分类",
        tone: "success",
      });
    } catch (e) { setError(e.message || "错题归类失败"); }
    setBusyId("");
  };

  const openCreate = () => { setEditingItem(null); setEditorOpen(true); };
  const openEdit = (item) => { setEditingItem(item); setEditorOpen(true); };
  const handleSaved = async () => {
    await loadList();
    showToast?.({ title: "错题库", message: "已保存到错题库", tone: "success" });
  };
  const handleDelete = async (item) => {
    const ok = await showConfirm({
      title: "删除错题",
      message: `删除后无法恢复（含题目图片）。确定删除这道${SOURCE_META[item.source_type || "platform"]?.label || ""}错题吗？`,
    });
    if (!ok) return;
    try {
      await window.openexam.db.removeWrongQuestion({ id: item.id });
      setList((prev) => prev.filter((row) => row.id !== item.id));
      if (selectedId === item.id) setSelectedId("");
      showToast?.({ title: "错题库", message: "错题已删除", tone: "success" });
    } catch (e) {
      setError(e.message || "删除失败");
    }
  };

  const enterSubject = (key) => {
    setActiveSubjectKey(key);
    setActiveModuleKey("");
    setSelectedId("");
    setShowAnswer(false);
  };
  const backToSubjects = () => {
    setActiveSubjectKey("");
    setActiveModuleKey("");
    setSelectedId("");
    setShowAnswer(false);
  };
  const pickModule = (key) => {
    setActiveModuleKey(key);
    setSelectedId("");
    setShowAnswer(false);
  };
  const pickQuestion = (id) => {
    setSelectedId(id);
    setShowAnswer(false);
  };

  return (
    <section className="main-panel wrong-book-panel">
      <header style={{ padding: "16px 0 0", display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="breadcrumb" style={{ margin: 0 }}>我的 &gt; 错题本</div>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 16, flexWrap: "wrap", paddingBottom: 14, borderBottom: "1px solid var(--line)" }}>
          <div>
            <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>今日复习台</div>
            <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.6px", lineHeight: 1 }}>
              {stats.due}
              <span style={{ fontSize: 14, fontWeight: 500, marginLeft: 8, color: "var(--muted)" }}>道待复习</span>
            </div>
            <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.6, color: "var(--muted)", maxWidth: 420 }}>
              平台上做错的题会自动收进来，也支持手动录入或上传自己整理的错题。
            </div>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button type="button" onClick={openCreate} className="primary-btn" style={{ padding: "8px 14px", borderRadius: 8 }}>＋ 录入错题</button>
            <button type="button" onClick={focusDue} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid var(--line)", background: "transparent", color: "var(--text)", fontWeight: 600, cursor: "pointer" }}>开始今日复习</button>
            <button type="button" onClick={loadList} style={{ padding: "8px 14px", borderRadius: 8, border: "none", background: "transparent", color: "var(--muted)", fontWeight: 600, cursor: "pointer" }}>刷新</button>
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 0 }}>
          {[
            { label: "今日新增", value: `+${stats.today}`, tone: "var(--danger)" },
            { label: "已掌握", value: stats.mastered, tone: "var(--success)" },
            { label: "累计错题", value: list.length, tone: "var(--accent)" },
            { label: "薄弱板块", value: stats.weakest, tone: "var(--warning)" },
          ].map((card, index, arr) => (
            <div
              key={card.label}
              style={{
                padding: "4px 16px 4px 0",
                borderRight: index < arr.length - 1 ? "1px solid var(--line)" : "none",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <span style={{ fontSize: 11, color: "var(--muted)" }}>{card.label}</span>
              <span style={{ fontSize: typeof card.value === "number" ? 22 : 15, fontWeight: 700, color: card.tone, letterSpacing: "-0.3px" }}>{card.value}</span>
            </div>
          ))}
        </div>
      </header>

      {englishWrong.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "12px 16px", borderRadius: 12, border: "1px solid var(--info-border)", background: "var(--info-soft)" }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>英语词库错词 · {englishWrong.length} 张</div>
            <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4 }}>
              来自英语学习插件：{englishWrong.slice(0, 5).map((card) => card.focus_en).filter(Boolean).join("、")}{englishWrong.length > 5 ? " 等" : ""}
            </div>
          </div>
          <button type="button" onClick={() => onOpenEnglishWrong?.()} className="primary-btn" style={{ padding: "8px 14px", borderRadius: 8, boxShadow: "none" }}>
            去词库错题本
          </button>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", borderBottom: "1px solid var(--line)", paddingBottom: 0 }}>
            {FILTERS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setFilter(item.key)}
                style={{
                  padding: "8px 0",
                  border: "none",
                  borderBottom: filter === item.key ? "2px solid var(--accent)" : "2px solid transparent",
                  background: "transparent",
                  color: filter === item.key ? "var(--accent)" : "var(--muted)",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: "pointer",
                  marginBottom: -1,
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div style={{ fontSize: 12, color: "var(--muted)" }}>按紧急度排序 · {filtered.length} 道</div>
            <button
              type="button"
              onClick={startRedo}
              disabled={!list.length}
              style={{
                padding: "6px 0",
                border: "none",
                background: "transparent",
                color: "var(--accent)",
                fontSize: 12,
                fontWeight: 700,
                cursor: list.length ? "pointer" : "not-allowed",
                opacity: list.length ? 1 : 0.55,
              }}
            >
              按当前筛选重做
            </button>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {SOURCE_FILTERS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                onClick={() => setSourceFilter(entry.key)}
                style={{
                  padding: "4px 12px",
                  borderRadius: 999,
                  border: `1px solid ${sourceFilter === entry.key ? "var(--accent)" : "var(--line)"}`,
                  background: sourceFilter === entry.key ? "var(--surface-soft)" : "transparent",
                  color: sourceFilter === entry.key ? "var(--accent)" : "var(--muted)",
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索题干、答案、错因、来源…"
            style={{
              flex: 1,
              minWidth: 180,
              maxWidth: 320,
              padding: "6px 12px",
              borderRadius: 999,
              border: "1px solid var(--line)",
              background: "var(--surface)",
              color: "var(--text)",
              fontSize: 12,
              outline: "none",
            }}
          />
        </div>
      </div>

      {error && (
        <div style={{ padding: "10px 0", borderTop: "1px solid var(--danger-border)", borderBottom: "1px solid var(--danger-border)", color: "var(--danger)", fontSize: 12 }}>
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ padding: "80px 0", textAlign: "center", color: "var(--muted)" }}>错题加载中…</div>
      ) : filtered.length === 0 ? (
        <div style={{ padding: "72px 0", textAlign: "center", color: "var(--muted)", borderTop: "1px dashed var(--line)", borderBottom: "1px dashed var(--line)", display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
          <span>{list.length === 0 ? "错题本还是空的。平台做错的题会自动收进来，也可以自己录入。" : "当前筛选下暂无错题，状态很棒。"}</span>
          {list.length === 0 && (
            <button type="button" onClick={openCreate} className="primary-btn" style={{ padding: "8px 18px", borderRadius: 8 }}>＋ 录入第一道错题</button>
          )}
        </div>
      ) : activeSubject ? (
        <>
          <section className="note-tree-wrap" style={{ flexShrink: 0 }}>
            <header className="note-tree-head">
              <button type="button" className="notes-ghost" onClick={backToSubjects}>← 全部学科</button>
              <h2>{activeSubject.name}</h2>
              <span className="note-tree-total">{activeSubject.items.length} 道 · 待复习 {activeSubject.due}</span>
            </header>

            <div className="note-tree">
              <div className="note-tree-col">
                <div className="note-tree-node is-root" title="学科">
                  <strong>{activeSubject.name}</strong>
                  <em>{activeSubject.items.length}</em>
                </div>
              </div>

              <div className="note-tree-col note-tree-modules">
                {moduleGroups.map((group) => (
                  <button
                    key={group.key}
                    type="button"
                    data-module-key={group.key}
                    className={`note-tree-node${activeModule?.key === group.key ? " is-active" : ""}${group.key === "__uncategorized__" ? " is-muted" : ""}`}
                    onClick={() => pickModule(group.key)}
                    title={group.label}
                  >
                    <strong>{group.label}</strong>
                    <em>{group.items.length}</em>
                  </button>
                ))}
                {!moduleGroups.length && <div className="note-tree-empty">该学科下还没有错题</div>}
              </div>

              <div className="note-tree-col note-tree-notes">
                {currentQuestions.length ? currentQuestions.map((item, index) => (
                  <button
                    key={item.id}
                    type="button"
                    data-question-id={item.id}
                    className={`note-tree-note${selectedItem?.id === item.id ? " is-active" : ""}`}
                    onClick={() => pickQuestion(item.id)}
                    title={questionPreview(item)}
                  >
                    <strong>{index + 1}. {questionPreview(item)}</strong>
                    <span>{sourceLine(item)} · {typeLabel(item.type)}</span>
                    <span>{stageMeta(item.review_stage).name} · 复习 {item.review_count || 0} 次 · {item.is_due ? "待复习" : formatTime(item.next_review_at, item.is_due)}</span>
                  </button>
                )) : (
                  <div className="note-tree-empty">这个知识模块下还没有错题</div>
                )}
              </div>
            </div>
          </section>

          {selectedItem && (
            <div ref={detailRef} style={{ flexShrink: 0 }}>
              <WrongQuestionDetail
                key={selectedItem.id}
                item={selectedItem}
                subjectName={activeSubject.name}
                index={selectedIndex}
                total={currentQuestions.length}
                showAnswer={showAnswer}
                onToggleAnswer={() => setShowAnswer((value) => !value)}
                onAskAI={onAskAI}
                onEdit={openEdit}
                onDelete={handleDelete}
                onUpdateReview={updateReview}
                onAddToToday={addToTodayReview}
                onAssignTaxonomy={assignTaxonomy}
                subjectChoices={subjectChoices}
                moduleOptionsBySubjectKey={moduleOptionsBySubjectKey}
                activeSubjectKey={activeSubjectKey}
                busyId={busyId}
              />
            </div>
          )}
        </>
      ) : (
        <div className="note-subjects">
          {subjectGroups.map((group) => (
            <button
              key={group.key}
              type="button"
              data-subject-key={group.key}
              className="note-subject-card"
              onClick={() => enterSubject(group.key)}
            >
              <strong>{group.name}</strong>
              <span className="note-subject-counts">
                <em>错题 {group.items.length}</em>
                <em>待复习 {group.due}</em>
                <em>已掌握 {group.mastered}</em>
              </span>
              <span className="note-subject-total">进入后按知识模块查看</span>
            </button>
          ))}
        </div>
      )}

      <WrongQuestionEditor
        open={editorOpen}
        item={editingItem}
        onClose={() => setEditorOpen(false)}
        onSaved={handleSaved}
      />
    </section>
  );
}

function WrongQuestionDetail({
  item,
  subjectName,
  index,
  total,
  showAnswer,
  onToggleAnswer,
  onAskAI,
  onEdit,
  onDelete,
  onUpdateReview,
  onAddToToday,
  onAssignTaxonomy,
  subjectChoices,
  moduleOptionsBySubjectKey,
  activeSubjectKey,
  busyId,
}) {
  const palette = CAT_COLORS[item.category] || CAT_COLORS.default;
  const images = Array.isArray(item.images) ? item.images : [];
  const options = Array.isArray(item.options) ? item.options : [];
  const answerKeys = useMemo(() => toAnswerKeys(item.answer || item.correct_answer), [item.answer, item.correct_answer]);
  const userKeys = useMemo(() => toAnswerKeys(item.user_answer), [item.user_answer]);
  const subjective = isSubjectiveType(item.type);
  const busyRemember = busyId === `${item.id}:remembered`;
  const busyAgain = busyId === `${item.id}:again`;
  const busyAdd = busyId === `${item.id}:add`;
  const busyTaxonomy = busyId === `${item.id}:taxonomy`;
  const moduleUncategorized = moduleKeyOf(item) === "__uncategorized__";
  const needsTaxonomy = activeSubjectKey === "__uncategorized__" || moduleUncategorized;
  const [draftSubjectKey, setDraftSubjectKey] = useState(
    activeSubjectKey && activeSubjectKey !== "__uncategorized__" ? activeSubjectKey : "",
  );
  const [draftModule, setDraftModule] = useState(moduleUncategorized ? "" : String(item.sub_category || ""));
  const moduleChoices = moduleOptionsBySubjectKey?.get(draftSubjectKey) || [];

  return (
    <section data-testid="wrong-question-detail" style={{ flexShrink: 0, border: "1px solid var(--line)", borderRadius: 14, background: "var(--surface)", overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap", padding: "10px 18px", borderBottom: "1px solid var(--line)", background: palette.bg }}>
        <span style={{ fontSize: 21, fontWeight: 800, color: palette.color, fontFamily: "monospace", lineHeight: 1 }}>{index + 1}</span>
        <span style={{ fontSize: 11, color: "var(--muted)", fontFamily: "monospace" }}>/{total}</span>
        <span style={{ fontSize: 11, fontWeight: 600, color: palette.color, padding: "2px 8px", borderRadius: 5, background: "var(--surface)" }}>{subjectName}</span>
        <span style={{ fontSize: 10, color: "var(--muted)", padding: "2px 7px", borderRadius: 5, background: "var(--neutral-soft-bg)" }}>{typeLabel(item.type)}</span>
        <span style={{ fontSize: 10, fontWeight: 700, color: "var(--info)", padding: "2px 8px", borderRadius: 999, background: "var(--info-soft)" }}>复习 {item.review_count || 0} 次</span>
        <span
          style={{
            fontSize: 10,
            fontWeight: 700,
            padding: "2px 8px",
            borderRadius: 999,
            color: item.reason ? "var(--warning)" : "var(--muted)",
            background: item.reason ? "var(--warning-soft)" : "var(--neutral-soft-bg)",
          }}
        >
          错因：{item.reason || "未记录"}
        </span>
        <span style={{ marginLeft: "auto", fontSize: 10.5, color: "var(--muted)", maxWidth: "46%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={sourceLine(item)}>
          {sourceLine(item)}
        </span>
      </div>

      {needsTaxonomy && (
        <div
          data-testid="wrong-taxonomy-editor"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            padding: "8px 18px",
            borderBottom: "1px dashed var(--line)",
            background: "var(--warning-soft)",
            fontSize: 12,
            color: "var(--muted)",
          }}
        >
          <strong style={{ color: "var(--warning)" }}>待归类</strong>
          <span>选择学科和知识模块后会自动归位</span>
          <select
            data-testid="wrong-taxonomy-subject"
            value={draftSubjectKey}
            onChange={(event) => {
              setDraftSubjectKey(event.target.value);
              setDraftModule("");
            }}
            style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", fontSize: 12 }}
          >
            <option value="">选择学科…</option>
            {(subjectChoices || []).map((choice) => (
              <option key={choice.key} value={choice.key}>{choice.name}</option>
            ))}
          </select>
          <select
            data-testid="wrong-taxonomy-module"
            value={draftModule}
            disabled={!draftSubjectKey || !moduleChoices.length}
            onChange={(event) => setDraftModule(event.target.value)}
            style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid var(--line)", background: "var(--surface)", color: "var(--text)", fontSize: 12, opacity: draftSubjectKey ? 1 : 0.6 }}
          >
            <option value="">未分类模块</option>
            {moduleChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>{choice.label}</option>
            ))}
          </select>
          <button
            type="button"
            data-testid="wrong-taxonomy-save"
            disabled={!draftSubjectKey || busyTaxonomy}
            onClick={() => onAssignTaxonomy?.(item, draftSubjectKey, draftModule)}
            style={{
              padding: "4px 12px",
              borderRadius: 6,
              border: "1px solid var(--accent-border-soft)",
              background: draftSubjectKey ? "var(--accent)" : "var(--surface-soft)",
              color: draftSubjectKey ? "#fff" : "var(--muted)",
              fontSize: 12,
              fontWeight: 700,
              cursor: draftSubjectKey && !busyTaxonomy ? "pointer" : "not-allowed",
            }}
          >
            {busyTaxonomy ? "保存中…" : "保存归类"}
          </button>
          {draftSubjectKey && !moduleChoices.length && (
            <span style={{ color: "var(--muted)" }}>该科目暂无已知模块，可先保存到学科下的未分类</span>
          )}
        </div>
      )}

      <div style={{ padding: "18px 20px 20px", display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ background: "var(--surface-soft)", borderRadius: 12, border: "1px solid var(--line)", padding: "18px 20px" }}>
          {(item.content_html || item.content) ? (
            <RichQuestionContent
              value={item.content_html || item.content}
              style={{ fontSize: 14, lineHeight: 1.85, color: "var(--text)", fontWeight: 500, letterSpacing: "0.15px", userSelect: "text" }}
            />
          ) : (
            <div style={{ fontSize: 13, lineHeight: 1.7, color: "var(--muted)" }}>
              {images.length ? `📷 图片题 · ${images.length} 张图，点「显示答案」查看` : "这道题没有题干文字"}
            </div>
          )}
        </div>

        {options.length > 0 && (
          <div>
            <div style={{ fontSize: 10, fontWeight: 600, color: "var(--muted)", letterSpacing: "0.8px", marginBottom: 9 }}>题目选项</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
              {options.map((opt) => {
                const selected = userKeys.includes(opt.key);
                const correct = showAnswer && answerKeys.includes(opt.key);
                let border = "1px solid var(--line)";
                let background = "var(--surface)";
                let tagBg = "var(--surface-soft)";
                let tagCol = "var(--muted)";
                if (correct) {
                  border = "1.5px solid var(--success)";
                  background = "var(--success-soft)";
                  tagBg = "var(--success)";
                  tagCol = "#fff";
                } else if (selected) {
                  border = `1.5px solid ${showAnswer ? "var(--danger)" : "var(--accent)"}`;
                  background = showAnswer ? "var(--danger-soft)" : "var(--accent-soft-bg)";
                  tagBg = showAnswer ? "var(--danger)" : "var(--accent)";
                  tagCol = "#fff";
                }
                return (
                  <div key={opt.key} style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "11px 14px", borderRadius: 10, border, background }}>
                    <span style={{ width: 22, height: 22, borderRadius: 5, flexShrink: 0, display: "grid", placeItems: "center", fontSize: 11, fontWeight: 700, background: tagBg, color: tagCol }}>{opt.key}</span>
                    <RichQuestionContent value={opt.content} className="rich-question-option" style={{ fontSize: 13, lineHeight: 1.65, color: "var(--text)", paddingTop: 1, flex: 1 }} />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {(item.user_answer || item.type === "fill" || subjective) && (
          <div style={{ fontSize: 12, lineHeight: 1.7, color: "var(--muted)" }}>
            <span style={{ fontWeight: 700, color: "var(--text)" }}>你的答案：</span>
            <RichQuestionContent value={item.user_answer || "未作答"} className="tb-inline" style={{ display: "inline-block", verticalAlign: "top", color: "var(--danger)", fontWeight: 700 }} />
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", paddingTop: 14, borderTop: "1px solid var(--line)" }}>
          <span style={{ fontSize: 12, color: "var(--muted)" }}>答案默认折叠，先自己回想一遍</span>
          <button
            type="button"
            data-testid="wrong-answer-toggle"
            onClick={onToggleAnswer}
            className={showAnswer ? "" : "primary-btn"}
            style={showAnswer
              ? { padding: "8px 14px", borderRadius: 8, border: "1px solid var(--line)", background: "transparent", color: "var(--text)", fontWeight: 700, cursor: "pointer" }
              : { padding: "8px 14px", borderRadius: 8, boxShadow: "none" }}
          >
            {showAnswer ? "收起答案" : "显示答案"}
          </button>
        </div>

        {showAnswer && (
          <div data-testid="wrong-answer-body" style={{ padding: "16px 18px", background: "var(--accent-soft-bg)", borderRadius: 10, border: "1px solid var(--accent-border-soft)" }}>
            <QuestionAnswerPanel
              key={item.id}
              question={item}
              editable={false}
              label={subjective ? "【参考答案】" : "【答案】"}
            />
            {(item.analysis_html || item.analysis) && (
              <div style={{ marginTop: 12, fontSize: 12, lineHeight: 1.85, color: "var(--muted)" }}>
                <div className="tb-label tb-label-plain" style={{ fontSize: 12, marginBottom: 6 }}>【解析】</div>
                <RichQuestionContent value={item.analysis_html || item.analysis} className="rich-question-analysis" />
              </div>
            )}
            {item.note && (
              <div style={{ marginTop: 12, fontSize: 12, color: "var(--muted)", lineHeight: 1.7 }}>
                <strong style={{ color: "var(--text)" }}>备注：</strong>{item.note}
              </div>
            )}
          </div>
        )}

        {showAnswer && images.length > 0 && (
          <div data-testid="wrong-question-images">
            <div style={{ fontSize: 10, fontWeight: 600, color: "var(--muted)", letterSpacing: "0.8px", marginBottom: 9 }}>题目图片</div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {images.map((url, imageIndex) => (
                <a key={url} href={url} target="_blank" rel="noreferrer" style={{ display: "block", width: 132, height: 132, borderRadius: 10, overflow: "hidden", border: "1px solid var(--line)" }}>
                  <img src={url} alt={`错题图片 ${imageIndex + 1}`} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                </a>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", paddingTop: 12, borderTop: "1px solid var(--line)" }}>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>
            上次复习 {item.last_review ? formatShort(item.last_review) : "尚未开始"} · 下次 {formatTime(item.next_review_at, item.is_due)}
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" onClick={() => onAskAI?.(item)} style={{ padding: "8px 0", border: "none", background: "transparent", color: "var(--accent)", fontWeight: 700, cursor: "pointer" }}>问 AI</button>
            {!item.is_due && (
              <button
                type="button"
                onClick={() => onAddToToday(item)}
                disabled={!!busyId}
                style={{ padding: "8px 12px", borderRadius: 8, border: "1px solid var(--accent-border-soft)", background: "transparent", color: "var(--accent)", fontWeight: 700, cursor: busyId ? "wait" : "pointer" }}
              >
                {busyAdd ? "加入中…" : "加入今日复习"}
              </button>
            )}
            <button type="button" onClick={() => onEdit(item)} style={{ padding: "8px 12px", borderRadius: 8, border: "1px solid var(--line)", background: "transparent", color: "var(--text)", fontWeight: 700, cursor: "pointer" }}>编辑</button>
            <button type="button" onClick={() => onDelete(item)} style={{ padding: "8px 12px", borderRadius: 8, border: "1px solid var(--danger-border)", background: "transparent", color: "var(--danger)", fontWeight: 700, cursor: "pointer" }}>删除</button>
            <button type="button" onClick={() => onUpdateReview(item, "again")} disabled={busyAgain || !!busyId} style={{ padding: "8px 12px", borderRadius: 8, border: "1px solid var(--danger-border)", background: "transparent", color: "var(--danger)", fontWeight: 700, cursor: busyId ? "wait" : "pointer" }}>{busyAgain ? "处理中..." : "继续复习"}</button>
            <button type="button" onClick={() => onUpdateReview(item, "remembered")} disabled={busyRemember || !!busyId} className="primary-btn" style={{ padding: "8px 14px", borderRadius: 8, boxShadow: "none" }}>{busyRemember ? "处理中..." : "记住了"}</button>
          </div>
        </div>
      </div>
    </section>
  );
}
