import React, { useEffect, useMemo, useRef, useState } from "react";
import { getRoleSettings, isRoleConfigured } from "../store/aiSettings.js";
import { buildPaperShareText, copyText } from "../utils/paperShare.js";
import { useDialog } from "../components/DialogProvider.jsx";
import { Field, Input, Textarea } from "../components/ui/Field.jsx";
import Button from "../components/ui/Button.jsx";
import Sticker from "../components/Sticker.jsx";

const CATEGORIES = [
  { key: "math", name: "数学" }, { key: "english", name: "英语" },
  { key: "politics", name: "政治" }, { key: "major", name: "专业课" },
];
const DEFAULT_MIXED_CATEGORIES = CATEGORIES.map((item) => item.key);

// 把「项目真实科目」转换成出题可选项：预设科目用 categoryKey（math/english/...，兼容旧逻辑与英语词库联动），
// 自定义科目用科目 id 作为 key，并携带 subjectId/name，保存时用于正确归组到该科目。
function buildCategoryOptions(subjects) {
  const fallback = CATEGORIES.map((item) => ({ key: item.key, name: item.name, subjectId: "", categoryKey: item.key }));
  const list = Array.isArray(subjects) ? subjects.filter((item) => item && item.name) : [];
  if (!list.length) return fallback;
  const seen = new Set();
  const options = [];
  for (const item of list) {
    const categoryKey = String(item.categoryKey || "").trim();
    const key = categoryKey || String(item.id || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    options.push({ key, name: item.name, subjectId: String(item.id || ""), categoryKey });
  }
  return options.length ? options : fallback;
}

const FOCUS_PRESETS = [
  { key: "standard", name: "通用组卷" },
  { key: "past_paper", name: "历年真题" },
  { key: "weakness", name: "薄弱考点" },
  { key: "custom", name: "自定义方向" },
];
const ANALYSIS_MODES = [
  { key: "brief", name: "简明解析" },
  { key: "thinking", name: "解题思路" },
];
const DIFFICULTIES = [
  { value: 1, label: "入门" }, { value: 2, label: "简单" }, { value: 3, label: "中等" },
  { value: 4, label: "较难" }, { value: 5, label: "困难" },
];
const ENGLISH_Q_TYPES = [
  { key: "cloze", name: "完形填空" },
  { key: "fill", name: "单词填空" },
  { key: "reading", name: "阅读理解" },
];
const PROGRESS_PHASES = [
  { min: 0, max: 8, text: "校验配置" },
  { min: 8, max: 18, text: "组装出题参数" },
  { min: 18, max: 76, text: "调用模型生成题目" },
  { min: 76, max: 90, text: "结构化整理题目" },
  { min: 90, max: 99, text: "质量检查与收尾" },
];
const LONG_WAIT_MS = 20000;
const CONFIG_DRAFT_KEY = "openexam_ai_generate_config_v1";

function getPhaseLabel(progress) {
  const current = PROGRESS_PHASES.find((phase) => progress >= phase.min && progress < phase.max);
  return current?.text || "处理中";
}

function normalizeErrorMessage(error, fallback = "生成失败，请稍后重试。") {
  const raw = String(error?.message || error || "").trim();
  if (!raw) return fallback;
  const lower = raw.toLowerCase();
  if (lower.includes("timeout") || lower.includes("timed out")) return "生成超时，请检查网络或减少题量后重试。";
  if (lower.includes("abort") || raw.includes("取消")) return "任务已取消，请重新发起生成。";
  if (raw.length > 120) return `${raw.slice(0, 120)}...`;
  return raw;
}

function getSavedPaperMeta(type) {
  if (type === "ai_practice") {
    return {
      label: "AI 练习",
      action: "开始练习",
      color: "var(--success)",
      background: "var(--success-soft)",
      border: "var(--success-border)",
    };
  }
  return {
    label: "AI 试卷",
    action: "开始答题",
    color: "var(--accent)",
    background: "var(--accent-soft-bg)",
    border: "var(--accent-border-soft)",
  };
}

function getTrackLabel() {
  return "考研";
}

function getFocusLabel(focus, customFocusName = "") {
  if (focus === "custom") return String(customFocusName || "自定义方向").trim() || "自定义方向";
  return FOCUS_PRESETS.find((item) => item.key === focus)?.name || focus || "通用组卷";
}

function getGeneratedTitle(config = {}) {
  const trackLabel = getTrackLabel();
  const focusLabel = getFocusLabel(config.focus, config.customFocusName);
  const modeLabel = config.mode === "mixed"
    ? "综合组卷"
    : (config.subjectName || CATEGORIES.find((item) => item.key === config.category)?.name || "专项");
  const difficultyLabel = DIFFICULTIES.find((item) => item.value === config.difficulty)?.label || "中等";
  return `${trackLabel} · ${focusLabel} · ${modeLabel} · ${difficultyLabel}`;
}

export default function AIGenerate({ onOpenPaper, onOpenSettings }) {
  const [config, setConfig] = useState(() => {
    const defaults = {
      track: "kaoyan",
      focus: "standard",
      customFocusName: "",
      mode: "single",
      category: "math",
      subjectId: "",
      subjectName: "",
      mixedCategories: [...DEFAULT_MIXED_CATEGORIES],
      analysisMode: "brief",
      includeCurrentAffairs: false,
      currentAffairsDays: 30,
      currentAffairsKeywords: "",
      difficulty: 3,
      count: 10,
      customPrompt: "",
      englishUseBank: false,
      englishDeck: "",
      englishQType: "cloze",
    };
    // 去设置配置 AI 后回到本页，保留已经选好的出题参数
    try {
      const saved = JSON.parse(sessionStorage.getItem(CONFIG_DRAFT_KEY) || "null");
      return saved && typeof saved === "object" ? { ...defaults, ...saved } : defaults;
    } catch {
      return defaults;
    }
  });
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState(null);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(0);
  const [phaseText, setPhaseText] = useState("等待生成");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [feedback, setFeedback] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyPapers, setHistoryPapers] = useState([]);
  const [saveTitle, setSaveTitle] = useState("");
  const [lastSavedPaper, setLastSavedPaper] = useState(null);
  const [editingPaperId, setEditingPaperId] = useState("");
  const [editingTitle, setEditingTitle] = useState("");
  const [actionBusy, setActionBusy] = useState("");
  const [englishDecks, setEnglishDecks] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [readingArticles, setReadingArticles] = useState([]);
  const [articleId, setArticleId] = useState("");
  const { toast: showToast, confirm: showConfirm } = useDialog();
  const progressTimerRef = useRef(null);
  const startedAtRef = useRef(0);
  const generationTokenRef = useRef(0);
  const longWaitWarnedRef = useRef(false);

  const categoryOptions = useMemo(() => buildCategoryOptions(subjects), [subjects]);

  const stopProgressTicker = () => {
    if (progressTimerRef.current) {
      clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  };

  const finishWithError = (message, phase = "生成失败", feedbackType = "error") => {
    stopProgressTicker();
    setProgress(100);
    setPhaseText(phase);
    setElapsedMs(Date.now() - startedAtRef.current);
    setError(message);
    pushFeedback(feedbackType, message);
    showToast({ title: phase, message, tone: feedbackType === "error" ? "danger" : feedbackType });
    setGenerating(false);
  };

  const pushFeedback = (type, text) => {
    const item = {
      id: `fb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type,
      text,
      time: new Date().toLocaleTimeString(),
    };
    setFeedback((prev) => [item, ...prev].slice(0, 8));
  };

  useEffect(() => {
    return () => stopProgressTicker();
  }, []);

  // 英语词库列表：插件未启用时接口不存在，静默跳过。
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const decks = await window.openexam?.translationReview?.listDecks?.();
        if (alive && Array.isArray(decks)) setEnglishDecks(decks);
      } catch { /* 英语插件未启用 */ }
    })();
    return () => { alive = false; };
  }, []);

  // 阅读模块里的外刊文章（AI 出题导入）：可在主界面 AI 出题里直接选用文章出题（联动）。
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const raw = await window.openexam?.translationReview?.paper?.articles?.();
        const payload = raw?.data ?? raw;
        const list = Array.isArray(payload?.articles) ? payload.articles : [];
        if (alive) setReadingArticles(list);
      } catch { /* 英语插件未启用 */ }
    })();
    return () => { alive = false; };
  }, []);

  // 真实科目列表：把「题目分类」替换为项目当前实际科目（预设 + 自定义）；科目接口不可用时静默回退到内置四科。
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await window.openexam?.subject?.list?.();
        if (alive && Array.isArray(list)) setSubjects(list);
      } catch { /* 科目接口不可用，回退内置分类 */ }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    try { sessionStorage.setItem(CONFIG_DRAFT_KEY, JSON.stringify(config)); } catch { /* 存不下只影响草稿 */ }
  }, [config]);

  // 科目列表变化后，若当前选中分类已不存在（例如删除了预设科目），自动回落到第一个真实科目。
  useEffect(() => {
    if (!categoryOptions.length) return;
    const hasSelected = config.mode === "mixed"
      ? (Array.isArray(config.mixedCategories) && config.mixedCategories.some((key) => categoryOptions.some((option) => option.key === key)))
      : categoryOptions.some((option) => option.key === config.category);
    if (hasSelected) return;
    setConfig((prev) => (prev.mode === "mixed"
      ? { ...prev, mixedCategories: [categoryOptions[0].key] }
      : { ...prev, category: categoryOptions[0].key, subjectId: categoryOptions[0].subjectId, subjectName: categoryOptions[0].name }));
  }, [categoryOptions, config.mode, config.category, config.mixedCategories]);

  useEffect(() => {
    if (generated?.title) {
      setSaveTitle(generated.title);
    }
  }, [generated?.title]);

  const handleGenerate = async () => {
    const token = generationTokenRef.current + 1;
    generationTokenRef.current = token;
    longWaitWarnedRef.current = false;
    setError(null);
    if (config.mode === "mixed" && (!Array.isArray(config.mixedCategories) || !config.mixedCategories.length)) {
      const msg = "综合组卷至少选择 1 个题目分类。";
      setError(msg);
      pushFeedback("warning", msg);
      showToast({ title: "参数不完整", message: msg, tone: "warning" });
      return;
    }
    if (!isRoleConfigured("teacher") || !window.openexam?.ai) {
      const msg = "请先点右上角「去配置 AI」配置模型和 API Key。";
      setError(msg);
      pushFeedback("error", msg);
      showToast({ title: "缺少 AI 配置", message: msg, tone: "warning" });
      return;
    }
    setGenerating(true);
    setProgress(3);
    setPhaseText("校验配置");
    setElapsedMs(0);
    setGenerated(null);
    setLastSavedPaper(null);
    setEditingPaperId("");
    setEditingTitle("");
    startedAtRef.current = Date.now();
    pushFeedback("info", "开始生成试卷。");
    stopProgressTicker();
    progressTimerRef.current = setInterval(() => {
      if (generationTokenRef.current !== token) {
        stopProgressTicker();
        return;
      }
      const elapsed = Date.now() - startedAtRef.current;
      setElapsedMs(elapsed);
      if (elapsed >= LONG_WAIT_MS && !longWaitWarnedRef.current) {
        longWaitWarnedRef.current = true;
        pushFeedback("warning", "等待时间较长，可点击“取消生成”并调整参数后重试。");
        showToast({ title: "生成耗时较长", message: "可点击“取消生成”并调整参数后重试。", tone: "warning", duration: 3200 });
      }
      setProgress((prev) => {
        const next = Math.min(98, prev + (prev < 25 ? 1.8 : prev < 60 ? 1.2 : prev < 90 ? 0.7 : 0.18));
        setPhaseText(next >= 95 ? "等待模型最终返回" : getPhaseLabel(next));
        return next;
      });
    }, 280);

    try {
      const settings = getRoleSettings("teacher");
      const selected = categoryOptions.find((item) => item.key === config.category);
      const categoryText = config.mode === "mixed"
        ? config.mixedCategories.map((key) => categoryOptions.find((c) => c.key === key)?.name || key).join("、")
        : (selected?.name || config.subjectName || config.category);
      // 把真实科目名/科目 id 透传给主进程，让提示词按项目实际科目出题，并用于保存归组。
      let effectiveConfig = config.mode === "mixed"
        ? { ...config, subjectNames: config.mixedCategories.map((key) => categoryOptions.find((c) => c.key === key)?.name).filter(Boolean) }
        : { ...config, subjectName: selected?.name || config.subjectName || "", subjectId: selected?.subjectId || config.subjectId || "" };
      // 联动阅读模块：选了外刊文章时，把文章正文交给主进程按阅读理理解风格出 5 道题
      const pickedArticle = articleId ? readingArticles.find((item) => item.id === articleId) : null;
      if (pickedArticle) {
        let articleText = "";
        try {
          const raw = await window.openexam?.translationReview?.paper?.get?.({ paperId: pickedArticle.id });
          const payload = raw?.data ?? raw;
          const paragraphs = Array.isArray(payload?.paragraphs) ? payload.paragraphs : [];
          const bodyCount = Number(pickedArticle.bodyCount) || paragraphs.length;
          articleText = paragraphs.slice(0, bodyCount).map((item) => String(item.text || "")).join("\n").slice(0, 9000);
        } catch { articleText = ""; }
        if (!articleText) {
          const msg = "读取所选文章正文失败，请确认阅读模块中的文章仍然存在。";
          finishWithError(msg, "生成失败", "error");
          return;
        }
        effectiveConfig = {
          ...effectiveConfig,
          mode: "single",
          category: "english",
          subjectName: "英语",
          subjectId: "",
          count: 5,
          article: { id: pickedArticle.id, title: pickedArticle.title, text: articleText },
        };
        pushFeedback("info", `已选文章《${pickedArticle.title}》，按阅读理理解风格出 5 道题。`);
      }
      pushFeedback("info", `参数已提交：${getTrackLabel()} / ${config.count}题 / ${categoryText}`);
      const result = await window.openexam.ai.generatePaper(settings, effectiveConfig);
      if (generationTokenRef.current !== token) return;
      if (result.success && result.questions?.length) {
        stopProgressTicker();
        setProgress(100);
        setPhaseText("生成完成");
        setElapsedMs(Date.now() - startedAtRef.current);
        pushFeedback("success", `生成成功，共 ${result.questions.length} 道题。${result.debugId ? ` [${result.debugId}]` : ""}`);
        showToast({ title: "生成成功", message: `共生成 ${result.questions.length} 道题目。`, tone: "success" });
        setGenerated({
          questions: result.questions,
          title: getGeneratedTitle(config),
          count: result.questions.length,
          time: new Date().toLocaleString(),
        });
      } else {
        const msg = normalizeErrorMessage(result.error || "AI 未返回有效题目。");
        const wrapped = `${msg}${result?.debugId ? ` [${result.debugId}]` : ""}`;
        finishWithError(wrapped, "生成失败", "error");
      }
    } catch (e) {
      if (generationTokenRef.current !== token) return;
      const msg = normalizeErrorMessage(e);
      const wrapped = `${msg}${e?.debugId ? ` [${e.debugId}]` : ""}`;
      finishWithError(wrapped, "生成失败", "error");
      return;
    }
    if (generationTokenRef.current === token) {
      setGenerating(false);
    }
  };

  const handleCancelGenerate = () => {
    if (!generating) return;
    generationTokenRef.current += 1;
    finishWithError("已取消本次生成，请调整参数后重试。", "已取消", "warning");
  };

  // 解析当前出题选择对应的真实科目（用于保存归组 / 标题）。
  const resolveSelectedSubject = () => {
    if (config.mode === "mixed") {
      const names = (config.mixedCategories || [])
        .map((key) => categoryOptions.find((item) => item.key === key)?.name)
        .filter(Boolean);
      return { name: names.length ? names.join("、") : "综合组卷", id: "" };
    }
    const option = categoryOptions.find((item) => item.key === config.category);
    return { name: option?.name || config.subjectName || "未分类", id: option?.subjectId || config.subjectId || "" };
  };

  const getGeneratedPaperPayload = (titleOverride = saveTitle) => ({
    paper: {
      title: String(titleOverride || generated?.title || "AI 智能试卷").trim() || "AI 智能试卷",
      year: new Date().getFullYear(),
      duration: Math.max(20, (generated?.count || 0) * 2),
      type: "ai_exam",
      subject: resolveSelectedSubject().name,
      question_count: generated?.count || 0,
      difficulty: config.difficulty,
    },
    questions: generated?.questions || [],
  });

  const handleSave = async (targetType) => {
    if (!generated?.questions?.length || !window.openexam?.db?.saveAIPaper) return;
    const title = String(saveTitle || generated?.title || "").trim();
    if (!title) {
      pushFeedback("warning", "请先填写保存名称。");
      showToast({ title: "保存名称为空", message: "请先填写保存名称。", tone: "warning" });
      return;
    }
    setActionBusy(`save:${targetType}`);
    try {
      const subjectInfo = resolveSelectedSubject();
      const r = await window.openexam.db.saveAIPaper({
        title,
        year: new Date().getFullYear(),
        subject: subjectInfo.name,
        subjectId: subjectInfo.id,
        category: config.mode === "mixed" ? "mixed" : config.category,
        subCategory: config.focus,
        difficulty: config.difficulty,
        duration: Math.max(targetType === "ai_practice" ? 15 : 20, (generated?.count || 0) * 2),
        type: targetType,
      }, generated.questions);
      const savedPaper = {
        id: r.paperId,
        title: r.title || title,
        type: r.type || targetType,
        question_count: r.questionCount || generated.questions.length,
        year: new Date().getFullYear(),
      };
      setLastSavedPaper(savedPaper);
      setEditingPaperId("");
      setEditingTitle("");
      setShowHistory(true);
      await loadHistoryPapers();
      pushFeedback("success", `${targetType === "ai_practice" ? "已保存自定义练习" : "已保存自定义试卷"}：${r.questionCount} 道题。`);
      showToast({ title: targetType === "ai_practice" ? "练习已保存" : "试卷已保存", message: `${r.questionCount} 道题已持久化到本地。`, tone: "success" });
    } catch (e) {
      pushFeedback("error", `保存失败：${e.message || "未知错误"}`);
      showToast({ title: "保存失败", message: e.message || "未知错误", tone: "danger" });
    } finally {
      setActionBusy("");
    }
  };

  const handleExportGeneratedPdf = async () => {
    if (!generated?.questions?.length || !window.openexam?.paper?.exportPdf) return;
    setActionBusy("pdf");
    try {
      const result = await window.openexam.paper.exportPdf(getGeneratedPaperPayload());
      if (result?.success) {
        pushFeedback("success", `PDF 已导出：${result.filePath}`);
        showToast({ title: "PDF 导出成功", message: result.filePath, tone: "success" });
      }
    } catch (error) {
      pushFeedback("error", error.message || "PDF 导出失败");
      showToast({ title: "PDF 导出失败", message: error.message || "未知错误", tone: "danger" });
    } finally {
      setActionBusy("");
    }
  };

  const handleShareGenerated = async () => {
    if (!generated?.questions?.length) return;
    setActionBusy("share");
    try {
      await copyText(buildPaperShareText(getGeneratedPaperPayload()));
      pushFeedback("success", "分享文案已复制，可直接发送。");
      showToast({ title: "复制成功", message: "分享文案已复制，可直接发送。", tone: "success" });
    } catch (error) {
      pushFeedback("error", error.message || "复制分享文案失败");
      showToast({ title: "复制失败", message: error.message || "复制分享文案失败", tone: "danger" });
    } finally {
      setActionBusy("");
    }
  };

  const loadHistoryPapers = async () => {
    if (!window.openexam?.db?.getSavedAIPapers) {
      setHistoryError("当前环境不支持 AI 保存内容读取。");
      return;
    }
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const rows = await window.openexam.db.getSavedAIPapers();
      const list = Array.isArray(rows) ? rows : [];
      setHistoryPapers(list);
      if (!list.length) {
        setHistoryError("暂无已保存内容，请先生成后点击保存。");
      }
    } catch (e) {
      showToast({ title: "读取历史失败", message: e.message || "读取已保存内容失败", tone: "danger" });
      setHistoryError(e.message || "读取已保存内容失败");
      setHistoryPapers([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleToggleHistory = async () => {
    const next = !showHistory;
    setShowHistory(next);
    if (next) {
      await loadHistoryPapers();
    }
  };

  const handleStartHistoryPaper = async (paper) => {
    if (!paper?.id || !onOpenPaper) return;
    try {
      await onOpenPaper(paper);
    } catch (e) {
      showToast({ title: "打开失败", message: e.message || "启动内容失败", tone: "danger" });
      setHistoryError(e.message || "启动内容失败");
    }
  };

  const handleBeginRenamePaper = (paper) => {
    setEditingPaperId(paper?.id || "");
    setEditingTitle(String(paper?.title || ""));
  };

  const handleCancelRenamePaper = () => {
    setEditingPaperId("");
    setEditingTitle("");
  };

  const handleConfirmRenamePaper = async (paperId) => {
    const title = String(editingTitle || "").trim();
    if (!paperId || !window.openexam?.db?.renameSavedPaper) return;
    if (!title) {
      pushFeedback("warning", "名称不能为空。");
      showToast({ title: "名称不能为空", message: "请输入新的保存名称。", tone: "warning" });
      return;
    }
    setActionBusy(`rename:${paperId}`);
    try {
      const updated = await window.openexam.db.renameSavedPaper(paperId, title);
      setHistoryPapers((prev) => prev.map((paper) => (paper.id === paperId ? { ...paper, title: updated.title } : paper)));
      setLastSavedPaper((prev) => (prev?.id === paperId ? { ...prev, title: updated.title } : prev));
      setEditingPaperId("");
      setEditingTitle("");
      pushFeedback("success", `已重命名：${updated.title}`);
      showToast({ title: "重命名成功", message: updated.title, tone: "success" });
    } catch (e) {
      pushFeedback("error", `重命名失败：${e.message || "未知错误"}`);
      showToast({ title: "重命名失败", message: e.message || "未知错误", tone: "danger" });
    } finally {
      setActionBusy("");
    }
  };


  const handleDeletePaper = async (paper) => {
    if (!paper?.id || !window.openexam?.db?.deleteSavedPaper) return;
    const confirmed = await showConfirm({
      title: '删除已保存内容',
      message: `确定删除“${paper.title || '未命名内容'}”吗？删除后不可恢复。`,
      confirmText: '确认删除',
      cancelText: '取消',
      tone: 'danger',
    });
    if (!confirmed) return;
    setActionBusy(`delete:${paper.id}`);
    try {
      const removed = await window.openexam.db.deleteSavedPaper(paper.id);
      if (lastSavedPaper?.id === paper.id) {
        setLastSavedPaper(null);
      }
      await loadHistoryPapers();
      pushFeedback("success", `已删除：${removed.title}`);
      showToast({ title: '删除成功', message: removed.title || '已删除保存内容', tone: 'success' });
    } catch (e) {
      pushFeedback("error", `删除失败：${e.message || "未知错误"}`);
      showToast({ title: '删除失败', message: e.message || '未知错误', tone: 'danger' });
    } finally {
      setActionBusy("");
    }
  };

  const toggleMixedCategory = (categoryKey) => {
    setConfig((prev) => {
      const current = Array.isArray(prev.mixedCategories) ? prev.mixedCategories : [];
      const exists = current.includes(categoryKey);
      const next = exists ? current.filter((item) => item !== categoryKey) : [...current, categoryKey];
      return { ...prev, mixedCategories: next };
    });
  };

  const elapsedSec = Math.max(0, Math.floor(elapsedMs / 1000));
  const elapsedText = `${Math.floor(elapsedSec / 60)}分${String(elapsedSec % 60).padStart(2, "0")}秒`;

  return (
    <section className="main-panel module-page ai-generate-page">
      <header className="ai-generate-head">
        <div className="breadcrumb" style={{ margin: 0 }}>AI 出题 &gt; 智能生成</div>
        <div className="ai-generate-title-row">
          <div className="ai-generate-mark">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          </div>
          <h2 className="page-heading">AI 智能出题</h2>
          {!isRoleConfigured("teacher") && (
            <div className="ai-generate-warn">
              <span className="ai-generate-warn-pill">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                AI 未配置
              </span>
              <button
                type="button"
                onClick={() => onOpenSettings?.()}
                className="ai-generate-warn-btn"
              >
                去配置 AI
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="ai-generate-body">
        {/* Config Panel */}
        <div className="ai-generate-config">
          <h3 className="ai-generate-section-title">出题配置</h3>

          <div className="ai-generate-fields">
            <div>
              <label className="ai-generate-label">出题素材</label>
              <div className="ai-generate-chips">
                <button
                  type="button"
                  onClick={() => setArticleId("")}
                  className={`ai-generate-chip${!articleId ? " is-active" : ""}`}
                >
                  按考点自拟
                </button>
                {readingArticles.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setArticleId(item.id)}
                    className={`ai-generate-chip${articleId === item.id ? " is-active" : ""}`}
                    title={`${item.title}（${item.bodyCount || 0} 段 · ${item.questionCount || 0} 题）`}
                  >
                    外刊：{item.title}
                  </button>
                ))}
              </div>
              {articleId ? (
                <div className="ai-generate-range-scale" style={{ marginTop: 6 }}>
                  <span>已选阅读文章：按六级 / 考研阅读理解风格出 5 道四选一题（含答案与解析），与阅读模块共用同一套 AI 配置。</span>
                </div>
              ) : null}
              {!readingArticles.length ? (
                <div className="ai-generate-range-scale" style={{ marginTop: 6 }}>
                  <span>还没有外刊文章：在英语插件「阅读」里点「导入外刊文章 · AI 出题」上传后即可在这里选用。</span>
                </div>
              ) : null}
            </div>

            <div>
              <label className="ai-generate-label">训练方向</label>
              <div className="ai-generate-chips">
                {FOCUS_PRESETS.map((item) => (
                  <button
                    key={item.key}
                    onClick={() => {
                      setConfig((prev) => {
                        const nextCategory = item.key === "idiom" ? "yanyu" : (item.key === "computer" ? "changshi" : prev.category);
                        return { ...prev, focus: item.key, category: nextCategory };
                      });
                    }}
                    className={`ai-generate-chip${config.focus === item.key ? " is-active" : ""}`}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
              {config.focus === "custom" && (
                <Input
                  value={config.customFocusName}
                  onChange={(e) => setConfig((prev) => ({ ...prev, customFocusName: e.target.value }))}
                  placeholder="输入训练方向，例如：公文写作、算法基础"
                  className="ai-generate-input"
                />
              )}
            </div>

            <div>
              <label className="ai-generate-label">组卷模式</label>
              <div className="ai-generate-chips">
                {[{ key: "single", name: "专项" }, { key: "mixed", name: "综合组卷" }].map((item) => (
                  <button
                    key={item.key}
                    onClick={() => setConfig((prev) => ({ ...prev, mode: item.key }))}
                    className={`ai-generate-chip${config.mode === item.key ? " is-active" : ""}`}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="ai-generate-label">
                {config.mode === "mixed" ? "综合题型覆盖" : "题目分类"}
              </label>
              <div className="ai-generate-chips">
                {categoryOptions.map((item) => {
                  const active = config.mode === "mixed"
                    ? config.mixedCategories.includes(item.key)
                    : config.category === item.key;
                  return (
                    <button
                      key={item.key}
                      onClick={() => {
                        if (config.mode === "mixed") {
                          toggleMixedCategory(item.key);
                        } else {
                          setConfig((prev) => ({ ...prev, category: item.key, subjectId: item.subjectId, subjectName: item.name }));
                        }
                      }}
                      className={`ai-generate-chip${active ? " is-active" : ""}`}
                    >
                      {item.name}
                    </button>
                  );
                })}
              </div>
            </div>

            {(config.mode === "mixed" ? config.mixedCategories.includes("english") : config.category === "english") && (
              <div className="ai-generate-checkbox-card">
                <label className="ai-generate-checkbox-row">
                  <input
                    type="checkbox"
                    checked={config.englishUseBank}
                    onChange={(e) => setConfig((prev) => ({ ...prev, englishUseBank: e.target.checked, category: prev.mode === "single" ? "english" : prev.category }))}
                  />
                  使用英语词库出题（完形 / 填空 / 阅读）
                </label>
                {config.englishUseBank && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }}>
                    <div>
                      <label className="ai-generate-label">选择词库</label>
                      <div className="ai-generate-chips">
                        <button
                          type="button"
                          onClick={() => setConfig((prev) => ({ ...prev, englishDeck: "" }))}
                          className={`ai-generate-chip${!config.englishDeck ? " is-active" : ""}`}
                        >
                          全部词库
                        </button>
                        {englishDecks.map((deck) => (
                          <button
                            key={deck.id}
                            type="button"
                            onClick={() => setConfig((prev) => ({ ...prev, englishDeck: deck.name }))}
                            className={`ai-generate-chip${config.englishDeck === deck.name ? " is-active" : ""}`}
                          >
                            {deck.name}
                          </button>
                        ))}
                      </div>
                      {!englishDecks.length && (
                        <div className="ai-generate-range-scale" style={{ marginTop: 6 }}>
                          <span>未检测到英语词库，请先在英语学习插件中建库并导入单词。</span>
                        </div>
                      )}
                    </div>
                    <div>
                      <label className="ai-generate-label">题型</label>
                      <div className="ai-generate-chips">
                        {ENGLISH_Q_TYPES.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => setConfig((prev) => ({ ...prev, englishQType: item.key }))}
                            className={`ai-generate-chip${config.englishQType === item.key ? " is-active" : ""}`}
                          >
                            {item.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="ai-generate-label">解析风格</label>
              <div className="ai-generate-chips">
                {ANALYSIS_MODES.map((item) => (
                  <button
                    key={item.key}
                    onClick={() => setConfig((prev) => ({ ...prev, analysisMode: item.key }))}
                    className={`ai-generate-chip${config.analysisMode === item.key ? " is-active" : ""}`}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="ai-generate-checkbox-card">
              <label className="ai-generate-checkbox-row">
                <input
                  type="checkbox"
                  checked={config.includeCurrentAffairs}
                  onChange={(e) => setConfig((prev) => ({ ...prev, includeCurrentAffairs: e.target.checked }))}
                />
                联动时政热点（AI 优先联网检索）
              </label>
              {config.includeCurrentAffairs && (
                <div className="ai-generate-checkbox-grid">
                  <Input
                    type="number"
                    min="7"
                    max="180"
                    value={config.currentAffairsDays}
                    onChange={(e) => setConfig((prev) => ({ ...prev, currentAffairsDays: Math.max(7, Math.min(180, Number(e.target.value) || 30)) }))}
                    className="ai-generate-input"
                  />
                  <Input
                    value={config.currentAffairsKeywords}
                    onChange={(e) => setConfig((prev) => ({ ...prev, currentAffairsKeywords: e.target.value }))}
                    placeholder="关键词，如：人工智能 + 两会 + 数字经济"
                    className="ai-generate-input"
                  />
                </div>
              )}
            </div>

            <div>
              <label className="ai-generate-label">难度层级</label>
              <div className="ai-generate-chips">
                {DIFFICULTIES.map((item) => (
                  <button
                    key={item.value}
                    onClick={() => setConfig((prev) => ({ ...prev, difficulty: item.value }))}
                    className={`ai-generate-chip is-flex${config.difficulty === item.value ? " is-active" : ""}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="ai-generate-label-row">
                <span>生成题数</span>
                <span className="ai-generate-value">{config.count} 题</span>
              </label>
              <input
                type="range"
                min="5"
                max="50"
                step="5"
                value={config.count}
                onChange={(e) => setConfig((prev) => ({ ...prev, count: +e.target.value }))}
                className="ai-generate-range"
                style={{ "--range-fill": `${((config.count - 5) / 45) * 100}%` }}
              />
              <div className="ai-generate-range-scale">
                <span>5</span>
                <span>50</span>
              </div>
            </div>

            <Field label="附加要求（可选）" htmlFor="ai-custom-prompt">
              <Textarea
                id="ai-custom-prompt"
                value={config.customPrompt}
                onChange={(e) => setConfig((prev) => ({ ...prev, customPrompt: e.target.value }))}
                placeholder="例如：重点覆盖成语辨析，增加计算机网络和操作系统题。"
                rows={3}
              />
            </Field>
          </div>

          {error && <div className="ai-generate-error">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, marginTop: 1 }}><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            <span style={{ lineHeight: 1.4 }}>{error}</span>
          </div>}

          {!generating ? (
            <button onClick={handleGenerate} className="ai-generate-submit">
              开始生成试卷
            </button>
          ) : (
            <div className="ai-generate-submit-row">
              <button disabled className="ai-generate-submit is-loading">
                生成中... {Math.round(progress)}%
              </button>
              <button onClick={handleCancelGenerate} className="ai-generate-cancel">
                取消生成
              </button>
            </div>
          )}
        </div>

        {/* Preview Panel */}
        <div className="ai-generate-preview">
          <div className="ai-generate-preview-head">
            <h3 className="ai-generate-section-title">生成预览</h3>
            <button
              onClick={handleToggleHistory}
              className={`ai-generate-history-btn${showHistory ? " is-active" : ""}`}
            >
              已保存
            </button>
          </div>

          {(generating || progress > 0 || feedback.length > 0) && (
            <div style={{ padding: "12px 14px", borderRadius: 10, border: "1px solid var(--line)", background: "var(--surface-soft)", display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>
                  生成进度 · {Math.round(progress)}%
                </div>
                <div style={{ fontSize: 10, color: "var(--muted)" }}>
                  {phaseText} · {elapsedText}
                </div>
              </div>
              <div style={{ height: 7, borderRadius: 999, background: "var(--neutral-soft-bg)", overflow: "hidden" }}>
                <div style={{ width: `${Math.max(0, Math.min(100, progress))}%`, height: "100%", borderRadius: 999, background: generating ? "linear-gradient(90deg, var(--accent), var(--info))" : (error ? "var(--danger)" : "var(--success)"), transition: "width 0.25s ease" }} />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 112, overflowY: "auto", paddingRight: 2 }}>
                {feedback.length ? feedback.map((item) => (
                  <div key={item.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 10 }}>
                    <span style={{ color: item.type === "error" ? "var(--danger)" : item.type === "success" ? "var(--success)" : item.type === "warning" ? "var(--warning)" : "var(--text)", lineHeight: 1.5 }}>{item.text}</span>
                    <span style={{ color: "var(--muted)", flexShrink: 0 }}>{item.time}</span>
                  </div>
                )) : (
                  <div style={{ fontSize: 10, color: "var(--muted)" }}>等待开始...</div>
                )}
              </div>
            </div>
          )}

          {lastSavedPaper && (
            <div style={{ border: "1px solid var(--success-border)", borderRadius: 12, background: "linear-gradient(180deg, var(--success-soft), rgba(73,182,148,0.04))", padding: "12px 14px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: "var(--success)" }}>已持久化保存</div>
                <div style={{ fontSize: 11, color: "var(--text)", marginTop: 4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {lastSavedPaper.title} · {lastSavedPaper.type === "ai_practice" ? "AI 练习" : "AI 试卷"}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                <Button variant="success-outline" size="sm" onClick={() => handleStartHistoryPaper(lastSavedPaper)}>
                  立即使用
                </Button>
                <Button variant="success-outline" size="sm" onClick={() => setShowHistory((prev) => !prev)}>
                  {showHistory ? "收起列表" : "查看已保存"}
                </Button>
              </div>
            </div>
          )}

          {showHistory && (
            <div style={{ border: "1px solid var(--line)", borderRadius: 10, background: "var(--surface)", padding: "12px 12px 10px", display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>已保存试卷 / 练习{historyPapers.length ? `（${historyPapers.length}）` : ""}</div>
                <Button variant="ghost" size="sm" onClick={loadHistoryPapers} disabled={historyLoading}>
                  {historyLoading ? "刷新中..." : "刷新"}
                </Button>
              </div>
              {historyError ? (
                <div style={{ fontSize: 11, color: "var(--danger)", lineHeight: 1.5 }}>{historyError}</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 180, overflowY: "auto", paddingRight: 2 }}>
                  {historyPapers.map((paper) => {
                    const meta = getSavedPaperMeta(paper.type);
                    const isJustSaved = lastSavedPaper?.id === paper.id;
                    const isEditing = editingPaperId === paper.id;
                    const isBusy = actionBusy === `rename:${paper.id}` || actionBusy === `delete:${paper.id}`;
                    return (
                    <div key={paper.id} style={{ border: isJustSaved ? `1px solid ${meta.border}` : "1px solid var(--line)", borderRadius: 8, padding: "8px 10px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: isJustSaved ? meta.background : "transparent", boxShadow: isJustSaved ? "0 6px 18px rgba(15,23,42,0.06)" : "none" }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        {isEditing ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <Input
                              value={editingTitle}
                              onChange={(e) => setEditingTitle(e.target.value)}
                              placeholder="输入新的名称"
                            />
                            <div style={{ fontSize: 10, color: "var(--muted)" }}>仅修改保存名称，不影响题目内容。</div>
                          </div>
                        ) : (
                          <>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                              <div style={{ fontSize: 12, color: "var(--text)", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                {paper.title || "未命名内容"}
                              </div>
                              <span style={{ flexShrink: 0, fontSize: 10, fontWeight: 700, padding: "3px 8px", borderRadius: 999, color: meta.color, background: meta.background, border: `1px solid ${meta.border}` }}>
                                {meta.label}
                              </span>
                            </div>
                            <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 2 }}>
                              {paper.year || "-"} · {(paper.question_count || 0)} 题 · {paper.created_at?.slice(0, 16).replace("T", " ") || "-"}
                            </div>
                          </>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
                        {isEditing ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleConfirmRenamePaper(paper.id)}
                              disabled={isBusy}
                            >
                              {actionBusy === `rename:${paper.id}` ? "保存中..." : "保存"}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={handleCancelRenamePaper}
                              disabled={isBusy}
                            >
                              取消
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              variant={paper.type === "ai_practice" ? "success-outline" : "outline"}
                              size="sm"
                              onClick={() => handleStartHistoryPaper(paper)}
                            >
                              {meta.action}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleBeginRenamePaper(paper)}
                            >
                              重命名
                            </Button>
                            <Button
                              variant="danger-outline"
                              size="sm"
                              onClick={() => handleDeletePaper(paper)}
                              disabled={isBusy}
                            >
                              {actionBusy === `delete:${paper.id}` ? "删除中..." : "删除"}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                  })}
                </div>
              )}
            </div>
          )}
          
          {generated ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, overflow: "auto", paddingRight: 8 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "14px 16px", background: "linear-gradient(180deg, var(--accent-soft-bg), rgba(31,157,104,0.03))", borderRadius: 12, border: "1px solid var(--accent-border-soft)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ width: 28, height: 28, borderRadius: 6, background: "var(--accent-soft-bg)", color: "var(--accent)", display: "grid", placeItems: "center" }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{generated.title}</div>
                    <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 2 }}>共 {generated.count} 道题目 · {generated.time}</div>
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 12, alignItems: "center" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <Input
                      value={saveTitle}
                      onChange={(e) => setSaveTitle(e.target.value)}
                      placeholder="输入保存名称，例如：言语理解冲刺卷"
                    />
                    <div style={{ fontSize: 10, color: "var(--muted)" }}>点击保存后将持久化到本地，重启应用后仍可在“已保存”中继续使用。</div>
                  </div>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <Button variant="outline" size="sm" onClick={() => handleSave("ai_exam")} disabled={!!actionBusy}>
                      {actionBusy === "save:ai_exam" ? "保存中..." : "保存试卷"}
                    </Button>
                    <Button variant="success-outline" size="sm" onClick={() => handleSave("ai_practice")} disabled={!!actionBusy}>
                      {actionBusy === "save:ai_practice" ? "保存中..." : "保存练习"}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={handleExportGeneratedPdf} disabled={!!actionBusy}>
                      {actionBusy === "pdf" ? "导出中..." : "导出 PDF"}
                    </Button>
                    <Button variant="outline" size="sm" onClick={handleShareGenerated} disabled={!!actionBusy}>
                      {actionBusy === "share" ? "复制中..." : "复制分享"}
                    </Button>
                  </div>
                </div>
              </div>
              
              <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 4 }}>
                {generated.questions.map((q, i) => (
                  <div key={i} style={{ display: "flex", gap: 10, paddingBottom: 14, borderBottom: "1px solid var(--line)" }}>
                    <div style={{ 
                      width: 20, height: 20, borderRadius: "50%", background: "var(--surface-soft)", color: "var(--muted)", 
                      fontSize: 11, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 
                    }}>
                      {i + 1}
                    </div>
                    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ fontSize: 12, color: "var(--text)", lineHeight: 1.6 }}>{q.content}</div>
                      {Array.isArray(q.options) && q.options.length > 0 && (
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                          {q.options.map((opt, idx) => (
                            <div key={`${i}_${opt.key || idx}`} style={{ fontSize: 11, color: "var(--muted)", background: "var(--neutral-soft-bg)", border: "1px solid var(--line)", borderRadius: 6, padding: "6px 8px", lineHeight: 1.5 }}>
                              <strong style={{ color: "var(--text)", marginRight: 4 }}>{opt.key || String.fromCharCode(65 + idx)}.</strong>
                              {opt.content}
                            </div>
                          ))}
                        </div>
                      )}
                      <div style={{ padding: "6px 10px", background: "var(--surface-soft)", borderRadius: 6, borderLeft: "3px solid var(--accent)" }}>
                        <span style={{ fontSize: 10, fontWeight: 600, color: "var(--muted)", marginRight: 8 }}>参考答案</span>
                        <span style={{ fontSize: 11, color: "var(--text)", fontWeight: 500 }}>{q.answer}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="ai-generate-empty">
              <Sticker variant="study" size={124} shape="photo" tape rotate={-5} className="ai-generate-empty-art" zoom={1.12} focus="50% 42%" />
              <div className="ai-generate-empty-copy">
                <h4>还没有生成试卷</h4>
                <p>在左侧挑好方向、难度和题数，点「开始生成试卷」，AI 会把整份练习写在这里。</p>
              </div>
              <ol className="ai-generate-steps">
                <li><i>1</i><span>选方向 · 组卷模式</span></li>
                <li><i>2</i><span>定难度 · 题数 · 要求</span></li>
                <li><i>3</i><span>生成后保存 / 导出 / 开练</span></li>
              </ol>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
