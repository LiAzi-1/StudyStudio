import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TEMPLATES, fillSlots } from "./writingContent.js";
import WritingEssay, { THEME_COLORS, MARK_CATEGORY_META } from "./WritingEssay.jsx";
import { buildSlotColors, slotStyle } from "./writingSlots.js";
import { buildTemplate, readOverrides, OVERRIDE_KEY } from "./writingMaterialTemplate.js";
import "./writing-material.css";
import Icon from "../../components/ui/Icon.jsx";
import PaperFloatCard from "../paper/PaperFloatCard.jsx";
import "./writing-pane.css";



function getApi() {
  return window.openexam?.translationReview;
}

const isEmptyList = (value) => !Array.isArray(value) || value.length === 0;

/** 人工改过的主题词按「模板 + 当前话题」存本机，下次打开还在 */
const editsKeyOf = (templateId) => `openexam:writing:wordEdits:${templateId}`;

function loadWordEdits(templateId) {
  try {
    const raw = window.localStorage.getItem(editsKeyOf(templateId));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveWordEdits(templateId, edits) {
  try { window.localStorage.setItem(editsKeyOf(templateId), JSON.stringify(edits)); } catch { /* 忽略 */ }
}

/**
 * 导入版覆盖内置模板时，补回被导入链路丢掉的富字段（金句库 / 范文 / 真题 / 中文替换值）。
 * 只补空值，不覆盖导入版已有内容，避免旧导入数据把内置金句分类挤掉。
 */
function mergeTemplateOverride(base, patch) {
  if (!base) return patch;
  const merged = { ...base, ...patch };
  if (isEmptyList(patch.goldQuotes)) merged.goldQuotes = base.goldQuotes || [];
  if (isEmptyList(patch.samples)) merged.samples = base.samples || [];
  if (isEmptyList(patch.questions)) merged.questions = base.questions || [];
  const patchMappingZh = patch.demo?.mappingZh;
  if (!patchMappingZh || !Object.keys(patchMappingZh).length) {
    merged.demo = { ...base.demo, ...patch.demo, mappingZh: base.demo?.mappingZh || {} };
  }
  if (Array.isArray(patch.slotExamples) && patch.slotExamples.length) {
    merged.slotExamples = patch.slotExamples.map((item) => {
      if (item?.valuesZh && Object.keys(item.valuesZh).length) return item;
      const old = (base.slotExamples || []).find((prev) => prev.label === item?.label);
      return old?.valuesZh ? { ...item, valuesZh: old.valuesZh } : item;
    });
  }
  return merged;
}

/** 浮窗里的单词详情：与真题卷阅读的标记详情保持同一套结构 */
function MarkFloatDetail({ mark, onRemove }) {
  if (!mark) return <p className="wp-muted">该标记已移除。</p>;
  const meta = MARK_CATEGORY_META[mark.category] || MARK_CATEGORY_META.writing;
  return (
    <div className="wp-float-mark">
      <div className="wp-float-mark-head">
        <strong className="wp-float-word">{mark.focusEn}</strong>
        <span className={`wp-cat-chip is-${mark.category || "writing"}`}>{meta.label}</span>
      </div>
      <p className="wp-float-hint">{mark.hintZh || "暂无中文释义"}</p>
      {mark.contextEn ? (
        <section className="wp-float-section">
          <h4>例句</h4>
          <p className="wp-float-example">{mark.contextEn}</p>
        </section>
      ) : null}
      <section className="wp-float-section">
        <h4>出处</h4>
        <p className="wp-float-ref">
          {mark.essayRef || "写作积累"}{mark.sentenceLabel ? ` · ${mark.sentenceLabel}` : ""}
        </p>
      </section>
      <div className="wp-float-actions">
        <button type="button" className="wp-btn ghost" onClick={() => onRemove?.(mark.id)}>移除标记</button>
      </div>
    </div>
  );
}

/** 浮窗里的词汇本：取代原来内嵌在作文页底部的「已标记写作词汇」面板 */
function MarkFloatList({ marks, activeMarkId, onOpen, onRemove }) {
  return (
    <section className="wp-marks is-float">
      <h3>已标记写作词汇（{marks.length}）</h3>
      {marks.length ? (
        <ul>
          {marks.map((item) => (
            <li key={item.id} className={activeMarkId === item.id ? "is-active" : ""}>
              <button type="button" className="wp-mark-row" onClick={() => onOpen?.(item)}>
                <span className={`wp-cat-chip is-${item.category || "writing"}`}>
                  {(MARK_CATEGORY_META[item.category] || MARK_CATEGORY_META.writing).label}
                </span>
                <span className="wp-mark-word">{item.focusEn}</span>
                <span className="wp-mark-hint">{item.hintZh}</span>
                <span className="wp-mark-ref">{item.essayRef}{item.sentenceLabel ? ` · ${item.sentenceLabel}` : ""}</span>
              </button>
              <button type="button" className="wp-mark-del" onClick={() => onRemove?.(item.id)}>移除</button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="wp-muted">还没有标记。阅读模式下选中句中的好词/好词组加入积累本。</p>
      )}
    </section>
  );
}

export default function WritingPane({ onOpenLibrary } = {}) {
  const [view, setView] = useState("templates");
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id);
  const [level, setLevel] = useState("advanced");
  const [readMode, setReadMode] = useState("read");
  const [openSlots, setOpenSlots] = useState([]);
  // 资料背诵取舍写 localStorage，改完 +1 触发 buildTemplate 重算
  const [reciteRev, setReciteRev] = useState(0);
  const [topicOverride, setTopicOverride] = useState(null);
  // 金句主题独立选择（与作文主题解耦）
  const [goldTheme, setGoldTheme] = useState("");
  // 被点选的替换位 key（点击卡片词句 → 原句高亮 / 练习拼写）
  const [pickedKeys, setPickedKeys] = useState(() => new Set());
  // 人工改过的主题词：{ 话题key: { 替换位key: { en, zh } } }
  const [wordEdits, setWordEdits] = useState({});
  const [editing, setEditing] = useState(null);
  // 长主题词（整句/长短语）默认收成 3 行，点「展开全文」再看全
  const [expandedKey, setExpandedKey] = useState(null);
  const [imported, setImported] = useState([]);
  const [marks, setMarks] = useState([]);
  // 标记词浮窗：与真题卷阅读同一套可拖动 / 记住位置的 PaperFloatCard
  const [floats, setFloats] = useState([]);
  const floatZRef = useRef(10);
  const [dialog, setDialog] = useState(null);
  const [pendingWord, setPendingWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPreview, setImportPreview] = useState(null);
  const [importSource, setImportSource] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState("");
  const [importQuality, setImportQuality] = useState(null);

  // 人工修改通道：逐句改中文，按同 id 覆盖保存——人工编辑后的版本就是唯一版本
  const [editOpen, setEditOpen] = useState(false);
  const [editRows, setEditRows] = useState([]);
  const [editBusy, setEditBusy] = useState(false);
  const importedIds = useMemo(() => new Set(imported.map((item) => item.id)), [imported]);

  // 预览 JSON 里缺中文的句子：实时解析，用于标红与硬门禁
  const importMissingZh = useMemo(() => {
    try {
      const obj = JSON.parse(importJsonText);
      const sentences = Array.isArray(obj?.sentences) ? obj.sentences : [];
      const missing = sentences.filter((item) => !String(item?.zh || "").trim());
      return { total: sentences.length, missing };
    } catch {
      return { total: 0, missing: [] };
    }
  }, [importJsonText]);
  const importCoverage = importMissingZh.total
    ? Math.round(((importMissingZh.total - importMissingZh.missing.length) / importMissingZh.total) * 100)
    : 100;
  const importBlocked = Boolean(importMissingZh.total) && importCoverage < 80;

  const templates = useMemo(() => {
    const map = new Map();
    TEMPLATES.forEach((item) => map.set(item.id, item));
    // 资料（翻译焚诀 / 焚诀plus / 批改报告 / 讲义）统一来自「外部导入」的资料库记录，
    // 不再内置；导入后与作文模板一起并入同一列表，走通用拍平渲染。
    imported.forEach((item) => {
      // 资料（翻译搭配 / 技巧精讲 / 作文批改 / 讲义）走通用拍平渲染，避免变成「0 句」坏模板
      if (item?.kind === "material" || item?.questionType === "material") {
        map.set(item.id, { ...buildTemplate(item), id: item.id, imported: true, isMaterial: true });
        return;
      }
      map.set(item.id, mergeTemplateOverride(map.get(item.id), item));
    });
    return [...map.values()];
  }, [imported, reciteRev]);

  const builtinIds = useMemo(() => new Set(TEMPLATES.map((item) => item.id)), []);
  const template = useMemo(
    () => templates.find((item) => item.id === templateId) || templates[0],
    [templates, templateId],
  );
  const isMaterial = Boolean(template?.isMaterial);
  const emptySet = useMemo(() => new Set(), []);
  const emptyMap = useMemo(() => ({}), []);
  const emptyArr = useMemo(() => [], []);
  const noop = useCallback(() => {}, []);
  // 资料句子右键：切换「背诵价值」，写回本机后触发重算（圆点 / 练习过滤即时更新）
  const onToggleRecite = useCallback((sentenceId) => {
    if (!isMaterial) return;
    const id = template.id || "material";
    const map = readOverrides(id);
    const current = template.sentences?.find((item) => item.id === sentenceId);
    const wasValuable = current ? current.recitable !== false : true;
    map[sentenceId] = !wasValuable;
    try { window.localStorage.setItem(OVERRIDE_KEY(id), JSON.stringify(map)); } catch { /* 忽略 */ }
    setReciteRev((value) => value + 1);
  }, [isMaterial, template]);
  // 金句主题独立选择（与作文主题解耦）：默认第一条
  const goldAll = template.goldQuotes || [];
  const goldOptions = goldAll.map((quote) => quote.label);
  const selectedGold = goldAll.find((quote) => quote.label === goldTheme) || goldAll[0] || null;

  // 主题词颜色：一个替换位一个色，正文高光 / 侧栏卡片 / 练习拼写共用
  const slotColors = useMemo(() => buildSlotColors(template), [template]);

  // 人工修改按「模板 + 话题」归档，换话题互不影响
  const topicKey = topicOverride?.label || "__base";
  const topicEdits = useMemo(() => wordEdits[topicKey] || {}, [wordEdits, topicKey]);

  const mapping = useMemo(() => {
    const merged = { ...(template.demo?.mapping || {}), ...(topicOverride?.values || {}) };
    Object.entries(topicEdits).forEach(([key, edit]) => {
      if (edit && String(edit.en || "").trim()) merged[key] = String(edit.en).trim();
    });
    if (selectedGold?.en) merged["金句"] = selectedGold.en;
    return merged;
  }, [template.demo?.mapping, topicOverride, selectedGold, topicEdits]);
  const themeColor = template.themeColor || THEME_COLORS[template.id] || "#5b8cff";

  const topicList = template.slotExamples?.length
    ? [
      { label: template.demo?.topicTitle || template.title, values: template.demo?.mapping || {} },
      ...template.slotExamples,
    ]
    : [];
  const currentTopicIndex = topicOverride
    ? Math.max(0, topicList.findIndex((item) => item.label === topicOverride.label))
    : 0;
  const selectTopic = (index) => {
    setTopicOverride(index === 0 ? null : template.slotExamples[index - 1]);
  };

  // 点击卡片里的词/句格子 → 记入 pickedKeys（阅读高亮 + 跟打/逐句练习拼写）
  const togglePicked = (key) => {
    if (!mapping[key]) return;
    setPickedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  // 挖空卡片英文值下方的中文小字
  const slotZh = (key) => {
    if (key === "金句" && selectedGold?.zh) return selectedGold.zh;
    if (topicEdits[key]?.zh) return topicEdits[key].zh;
    if (topicOverride?.valuesZh && topicOverride.valuesZh[key]) return topicOverride.valuesZh[key];
    if (template.demo?.mappingZh && template.demo.mappingZh[key]) return template.demo.mappingZh[key];
    if (key === "A" || key === "B") {
      const label = String(topicOverride?.label || template.demo?.topicTitle || "").replace(/（.*?）|\(.*?\)/g, "");
      const halves = label.split(/\s*[\/／]\s*/).map((item) => item.trim()).filter(Boolean);
      if (halves.length >= 2) return key === "A" ? halves[0] : halves[1];
    }
    return "";
  };

  // 主题词人工修改：改完直接进 mapping，正文高光 / 跟打拼写 / 朗读 / 卡片中文一起变
  const startEditSlot = (key) => {
    setError("");
    setEditing({ key, en: mapping[key] || "", zh: slotZh(key) || "" });
  };

  const writeEdits = (mutate) => {
    setWordEdits((prev) => {
      const nextTopic = { ...(prev[topicKey] || {}) };
      mutate(nextTopic);
      const next = { ...prev, [topicKey]: nextTopic };
      saveWordEdits(template.id, next);
      return next;
    });
  };

  const commitEditSlot = () => {
    if (!editing) return;
    const en = String(editing.en || "").trim().replace(/\s+/g, " ");
    const zh = String(editing.zh || "").trim();
    if (!en) {
      setError("英文主题词不能为空");
      return;
    }
    writeEdits((nextTopic) => { nextTopic[editing.key] = { en, zh }; });
    setEditing(null);
    setError("");
    setToast(`已更新主题词：${en} · 正文、练习、朗读已同步`);
    setTimeout(() => setToast(""), 2600);
  };

  const resetEditSlot = (key) => {
    writeEdits((nextTopic) => { delete nextTopic[key]; });
    setEditing(null);
    setToast("已恢复模板原词");
    setTimeout(() => setToast(""), 2200);
  };

  const jumpToBlock = (seg) => {
    document.getElementById(`wp-block-${template.id}-${seg}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const loadMarks = useCallback(async () => {
    try {
      const resp = await getApi()?.writing?.marks?.();
      if (resp?.ok) setMarks(resp.data?.marks || []);
    } catch {
      /* 离线或未初始化时静默 */
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const resp = await getApi()?.writing?.listTemplates?.();
      if (resp?.ok) setImported(resp.data?.templates || []);
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    loadMarks();
    loadTemplates();
  }, [loadMarks, loadTemplates]);

  useEffect(() => {
    setOpenSlots([]);
    setTopicOverride(null);
    setGoldTheme(template.goldQuotes?.[0]?.label || "");
    setPickedKeys(new Set());
    setWordEdits(loadWordEdits(template.id));
    setEditing(null);
    setExpandedKey(null);
  }, [template.id]);

  useEffect(() => {
    if (!dialog && !importOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (dialog && !busy) setDialog(null);
      if (importOpen && !importBusy) setImportOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [dialog, importOpen, busy, importBusy]);

  const toggleSlot = (sentence, key) => {
    const id = `${sentence.id}:${key}`;
    setOpenSlots((prev) => {
      // 一次只展开一个挖空：点同一个收起，点别的直接替换
      if (prev.some((item) => item.id === id)) return [];
      return [{
        id,
        key,
        sentenceLabel: `第${sentence.block}段 · ${sentence.functionTag}`,
      }];
    });
  };

  const pickTemplate = (id) => {
    setTemplateId(id);
    setView("sentences");
  };

  // 选中英文 → 直接入库（不弹确认框）：中文释义由 AI 按例句语境补全
  const quickAddMark = async (focus, sentenceObj, extra = {}) => {
    const text = String(focus || "").trim();
    if (!text || !template) return;
    const isObj = extra && typeof extra === "object";
    const category = isObj ? extra.category : extra;
    const essayRef = template.title;
    const sentenceLabel = (isObj && extra.sentenceLabel)
      || (sentenceObj ? `第${sentenceObj.block}段·${sentenceObj.functionTag}` : "");
    const example = (isObj && extra.example)
      || (sentenceObj ? fillSlots(sentenceObj[level] || "", mapping) : text);
    const cat = MARK_CATEGORY_META[category] ? category : "writing";
    const already = marks.some((item) => String(item.focusEn || "").toLowerCase() === text.toLowerCase()
      && String(item.essayRef || "") === essayRef
      && String(item.sentenceLabel || "") === sentenceLabel);
    if (already) {
      setToast(`「${text}」已在积累本`);
      setTimeout(() => setToast(""), 2000);
      return;
    }
    setError("");
    setPendingWord(text);
    try {
      const resp = await getApi()?.writing?.addWordAuto?.({
        focusEn: text,
        exampleEn: example,
        sourceKind: "sentence",
        essayRef,
        sentenceLabel,
        category: cat,
      });
      if (resp?.ok) {
        await loadMarks();
        const hint = resp.data?.hintZh || "";
        setToast(hint ? `已加入积累本：${text} · ${hint}` : `已加入积累本：${text}`);
        setTimeout(() => setToast(""), 2800);
      } else if (resp?.code === "E-WR-AI-001" || resp?.code === "E-WR-002") {
        // AI 不可用：退回手动填写弹窗，避免选中的词丢失
        setDialog({ focus: text, hintZh: "", example, essayRef, sentenceLabel, note: "", category: cat });
        setToast("AI 未配置，请手动填写中文释义");
        setTimeout(() => setToast(""), 2600);
      } else {
        setError(resp?.message || resp?.code || "加入失败");
      }
    } catch (err) {
      setError(err?.message || "加入失败");
    } finally {
      setPendingWord("");
    }
  };

  // 侧栏英文（主题词替换值 / 金句）：划选即加生词，与正文同一份积累本数据
  const sidebarMarkFromEvent = (event, english, label) => {
    const sel = window.getSelection?.();
    const text = String(sel?.toString?.() || "").trim();
    if (!text || text.length > 80 || /\n/.test(text)) return;
    if (sel?.anchorNode && event.currentTarget && !event.currentTarget.contains(sel.anchorNode)) return;
    quickAddMark(text, null, { example: String(english || ""), sentenceLabel: label });
  };

  const openEdit = () => {
    if (!template) return;
    if (template.isMaterial) {
      setToast("资料为只读展示，暂不支持逐句编辑");
      setTimeout(() => setToast(""), 2200);
      return;
    }
    setEditRows((template.sentences || []).map((s) => ({
      id: s.id,
      seq: s.seq,
      functionTag: s.functionTag,
      advanced: s.advanced || s.standard || "",
      zh: s.zh || "",
    })));
    setError("");
    setEditOpen(true);
  };

  const saveEdit = async () => {
    if (!template) return;
    setEditBusy(true);
    setError("");
    try {
      const { quality: _q, missingZh: _m, imported: _i, ...base } = template;
      const merged = {
        ...base,
        sentences: (base.sentences || []).map((s) => {
          const row = editRows.find((item) => item.id === s.id);
          return row ? { ...s, zh: row.zh } : s;
        }),
      };
      const resp = await getApi()?.writing?.importTemplate?.({
        template: merged,
        sourceDoc: template.sourceDoc || "人工修改",
      });
      if (resp?.ok) {
        await loadTemplates();
        setTemplateId(resp.data?.template?.id || templateId);
        setEditOpen(false);
        setToast(`已保存人工修改：${resp.data?.template?.title || ""}`);
        setTimeout(() => setToast(""), 2600);
      } else {
        setError(resp?.message || resp?.code || "保存失败");
      }
    } catch (err) {
      setError(err?.message || "保存失败");
    } finally {
      setEditBusy(false);
    }
  };

  const submitDialog = async () => {
    if (!dialog) return;
    if (!String(dialog.hintZh || "").trim()) {
      setError("请先填写中文释义");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const resp = await getApi()?.writing?.addWord?.({
        focusEn: dialog.focus,
        hintZh: dialog.hintZh,
        exampleEn: dialog.example,
        sourceKind: "sentence",
        sourceId: "",
        essayRef: dialog.essayRef,
        sentenceLabel: dialog.sentenceLabel,
        note: dialog.note,
        category: dialog.category || "writing",
      });
      if (resp?.ok) {
        await loadMarks();
        setToast(`已加入积累本 · 出自 ${dialog.essayRef}`);
        setDialog(null);
        setTimeout(() => setToast(""), 2600);
      } else {
        setError(resp?.message || resp?.code || "加入失败");
      }
    } catch (err) {
      setError(err?.message || "加入失败");
    } finally {
      setBusy(false);
    }
  };

  

  const removeMark = async (markId) => {
    try {
      const resp = await getApi()?.writing?.removeWord?.({ markId });
      if (resp?.ok) {
        await loadMarks();
        setToast("已移除标记");
        setTimeout(() => setToast(""), 2200);
      }
    } catch { /* 忽略 */ }
  };

  // 浮窗引擎：与真题卷阅读共用 PaperFloatCard（可拖动 / 记住位置）
  const raiseFloat = (id) => {
    floatZRef.current += 1;
    setFloats((prev) => prev.map((panel) => (panel.id === id ? { ...panel, z: floatZRef.current } : panel)));
  };
  const closeFloat = (id) => setFloats((prev) => prev.filter((panel) => panel.id !== id));
  const openFloat = (panel) => {
    setFloats((prev) => {
      const existing = prev.find((item) => item.id === panel.id);
      floatZRef.current += 1;
      if (existing) return prev.map((item) => (item.id === panel.id ? { ...item, z: floatZRef.current } : item));
      const index = prev.length;
      return [...prev, {
        ...panel,
        z: floatZRef.current,
        initial: {
          x: Math.max(16, Math.min(window.innerWidth - 380, (panel.x ?? window.innerWidth - 400) - index * 16)),
          y: Math.max(70, Math.min(window.innerHeight - 240, (panel.y ?? 120) + index * 16)),
          w: panel.w || 340,
          h: panel.h || 360,
        },
      }];
    });
  };
  // 点击正文 / 资料里的已标记词：开单词详情浮窗
  const openMarkFloat = (mark, event) => {
    if (!mark?.id) return;
    openFloat({
      id: `mark-${mark.id}`,
      kind: "mark",
      markId: mark.id,
      x: event?.clientX ? event.clientX + 18 : undefined,
      y: event?.clientY ? event.clientY - 20 : undefined,
    });
  };
  // 顶栏「已标记 N 条」：开词汇本浮窗
  const openMarksFloat = () => openFloat({ id: "marks", kind: "list", w: 430, h: 420, x: window.innerWidth - 470, y: 130 });
  const removeMarkInFloat = async (markId) => { await removeMark(markId); closeFloat(`mark-${markId}`); };
  const resolveFloatMark = (panel) => marks.find((item) => item.id === panel.markId) || null;
  const activeMarkId = useMemo(() => {
    const panel = [...floats].reverse().find((item) => item.kind === "mark");
    return panel ? panel.markId : null;
  }, [floats]);

  const removeTemplate = async (event, id) => {
    event.stopPropagation();
    if (!window.confirm("删除这个模板？可在数据回收站恢复。")) return;
    const resp = await getApi()?.writing?.deleteTemplate?.({ id });
    if (resp?.ok) {
      await loadTemplates();
      if (templateId === id) setTemplateId(TEMPLATES[0].id);
      setToast("已删除模板");
      setTimeout(() => setToast(""), 2200);
    }
  };

  const resetImport = () => {
    setImportText("");
    setImportJsonText("");
    setImportPreview(null);
    setImportQuality(null);
    setImportSource("");
    setImportError("");
  };

  const setPreview = (obj, source = "", quality = null) => {
    setImportPreview(obj);
    setImportJsonText(JSON.stringify(obj, null, 2));
    setImportQuality(quality || obj?.quality || null);
    if (source) setImportSource(source);
  };

  const onPickFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportError("");
    setImportSource(file.name);
    try {
      if (/\.docx$/i.test(file.name)) {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const base64 = String(dataUrl).split(",")[1] || "";
        const resp = await getApi()?.writing?.extractDocx?.({ base64 });
        if (resp?.ok) setImportText(resp.data?.text || "");
        else setImportError(resp?.message || "docx 解析失败");
      } else {
        const text = await file.text();
        setImportText(text);
      }
    } catch (err) {
      setImportError(err?.message || "读取文件失败");
    }
    event.target.value = "";
  };

  const parseImport = async () => {
    const raw = importText.trim();
    if (!raw) {
      setImportError("请先粘贴模板文本，或选择一个文件");
      return;
    }
    setImportBusy(true);
    setImportError("");
    try {
      // 明显是「翻译讲义」的整段文本（如翻译焚诀）：直接按资料结构化，保留低级/高级写法分组
      const looksGuide = !raw.startsWith("{") && /第[一二三四五六七八九十]+类|低级写法|低分写法|低端写法|高级处理|常用表达|翻译焚诀/.test(raw);
      if (looksGuide) {
        const resp = await getApi()?.writing?.importMaterial?.({ text: raw, docType: "translation_guide", sourceDoc: importSource });
        if (resp?.ok) {
          await loadTemplates();
          const id = resp.data?.material?.id;
          if (id) setTemplateId(id);
          setView("sentences");
          setImportOpen(false);
          resetImport();
          setToast(`已解析导入资料：${resp.data?.material?.title || ""}`);
          setTimeout(() => setToast(""), 2600);
        } else {
          setImportError(resp?.message || "解析资料失败");
        }
        return;
      }
      if (raw.startsWith("{")) {
        const obj = JSON.parse(raw);
        setPreview(obj, importSource, obj?.quality || null);
      } else {
        const resp = await getApi()?.writing?.parseTemplate?.({ text: raw });
        if (resp?.ok) setPreview(resp.data?.template, importSource, resp.data?.quality || null);
        else setImportError(resp?.message || "AI 解析失败");
      }
    } catch (err) {
      setImportError(err?.message || "解析失败");
    } finally {
      setImportBusy(false);
    }
  };

  const autoImportRun = async () => {
    const raw = importText.trim();
    if (!raw) {
      setImportError("请先粘贴模板文本，或选择一个文件");
      return;
    }
    setImportBusy(true);
    setImportError("");
    try {
      const resp = await getApi()?.writing?.autoImport?.({ text: raw, sourceDoc: importSource });
      if (!resp?.ok) {
        setImportError(resp?.message || "自动导入失败");
        return;
      }
      if (resp.data?.imported) {
        await loadTemplates();
        setTemplateId(resp.data?.template?.id || templateId);
        setView("sentences");
        setImportOpen(false);
        resetImport();
        const backfillNote = resp.data?.backfill?.filled
          ? `（AI 补译 ${resp.data.backfill.filled} 句中文）`
          : "";
        setToast(`已自动导入：${resp.data?.template?.title || ""}${backfillNote}`);
        setTimeout(() => setToast(""), 2600);
        return;
      }
      setPreview(resp.data?.template, importSource, resp.data?.quality || null);
      const issues = resp.data?.quality?.issues || [];
      setImportError(issues.length
        ? `需校对：${issues.join("；")}`
        : "自动导入置信度不足，请校对后再确认");
    } catch (err) {
      setImportError(err?.message || "自动导入失败");
    } finally {
      setImportBusy(false);
    }
  };

  const saveImport = async () => {
    let obj = null;
    try {
      obj = JSON.parse(importJsonText);
    } catch {
      setImportError("模板 JSON 格式错误，请检查后再导入");
      return;
    }
    // JSON 带 blocks 无 sentences / kind=material → 按「资料」导入（不走模板 80% 中文门禁）
    const looksMaterial = obj && (obj.kind === "material" || (Array.isArray(obj.blocks) && !Array.isArray(obj.sentences)));
    if (looksMaterial) {
      setImportBusy(true);
      setImportError("");
      try {
        const resp = await getApi()?.writing?.importMaterial?.({ payload: obj, sourceDoc: importSource });
        if (resp?.ok) {
          await loadTemplates();
          const id = resp.data?.material?.id || obj.id;
          if (id) setTemplateId(id);
          setView("sentences");
          setImportOpen(false);
          resetImport();
          setToast(`已导入资料：${resp.data?.material?.title || obj.title || ""}`);
          setTimeout(() => setToast(""), 2600);
        } else {
          setImportError(resp?.message || "导入资料失败");
        }
      } catch (err) {
        setImportError(err?.message || "导入资料失败");
      } finally {
        setImportBusy(false);
      }
      return;
    }
    setImportBusy(true);
    setImportError("");
    try {
      const resp = await getApi()?.writing?.importTemplate?.({ template: obj, sourceDoc: importSource });
      if (resp?.ok) {
        await loadTemplates();
        setTemplateId(resp.data?.template?.id || templateId);
        setView("sentences");
        setImportOpen(false);
        resetImport();
        setToast(`已导入模板：${resp.data?.template?.title || obj.title || ""}`);
        setTimeout(() => setToast(""), 2600);
      } else {
        setImportError(resp?.message || "导入失败");
      }
    } catch (err) {
      setImportError(err?.message || "导入失败");
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <div className={`wp-page ${view === "sentences" && !isMaterial ? "has-slot-rail" : ""}`}>
      <header className="wp-head">
        <div>
          <h2>写作</h2>
          <p>读模板、拆句式、积累写作词汇；选中英文即可标记。</p>
        </div>
        <div className="wp-head-right">
          <button type="button" className="wp-count wp-count-btn" onClick={openMarksFloat} title="查看已标记写作词汇（浮窗）">已标记 {marks.length} 条</button>
          {pendingWord ? <span className="wp-count">AI 补释义：{pendingWord}…</span> : null}
          <button type="button" className="wp-btn" onClick={openEdit}>编辑模板</button>
          <button type="button" className="wp-btn" onClick={() => { setImportOpen(true); resetImport(); }}>导入模板</button>
          <button type="button" className="wp-btn" onClick={() => onOpenLibrary?.()}>打开积累本</button>
        </div>
      </header>

      <nav className="wp-tabs">
        {view === "sentences" ? (
          <button type="button" className="wp-back-btn" onClick={() => setView("templates")}>← 返回</button>
        ) : null}
        <select className="wp-select" value={templateId} onChange={(event) => pickTemplate(event.target.value)}>
          {templates.map((item) => (
            <option key={item.id} value={item.id}>{item.isMaterial ? "资料 · " : ""}{item.title}</option>
          ))}
        </select>
      </nav>

      {toast ? <div className="wp-toast" role="status">{toast}</div> : null}
      {error ? <div className="wp-error" role="alert">{error}</div> : null}

      <div className="wp-body">
        {view === "templates" ? (
          <div className="wp-grid">
            {templates.map((item) => {
              const builtin = builtinIds.has(item.id);
              return (
                <div
                  key={item.id}
                  className={`wp-card${item.isMaterial ? " wp-card-material" : ""}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => pickTemplate(item.id)}
                  onKeyDown={(event) => { if (event.key === "Enter") pickTemplate(item.id); }}
                >
                  <div className="wp-card-top">
                    <strong>{item.title}</strong>
                    <span className={`wp-chip${item.isMaterial ? " is-material" : ""}`}>{builtin ? item.examLevel : item.isMaterial ? "资料" : "导入"}</span>
                  </div>
                  <span className="wp-card-sub">{item.subtitle}</span>
                  <p className="wp-card-summary">{item.summary}</p>
                  <div className="wp-card-stats">
                    <span>{item.blocks?.length || 0} 段</span>
                    <span>{item.sentences?.length || 0} 句</span>
                    <span>{item.slots?.length || 0} 替换位</span>
                    {importedIds.has(item.id) ? (
                      <button
                        type="button"
                        className="wp-card-del"
                        onClick={(event) => removeTemplate(event, item.id)}
                      >
                        删除
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {view === "sentences" ? (
          <div className="wp-essay-view">
            {isMaterial ? (
              <p className="wp-recite-tip">右上角圆点 = 有背诵价值；在句子上右键可取消 / 恢复，练习只练“要背”的句子。</p>
            ) : null}
            <WritingEssay
              template={template}
              level={level}
              setLevel={setLevel}
              marks={marks}
              onRequestMark={quickAddMark}
              readMode={readMode}
              setReadMode={setReadMode}
              openSlots={isMaterial ? emptyArr : openSlots}
              onToggleSlot={isMaterial ? noop : toggleSlot}
              mapping={isMaterial ? emptyMap : mapping}
              pickedKeys={isMaterial ? emptySet : pickedKeys}
              slotColors={isMaterial ? emptyMap : slotColors}
              showReciteMarks={isMaterial}
              onToggleRecite={isMaterial ? onToggleRecite : null}
              onOpenMark={openMarkFloat}
              activeMarkId={activeMarkId}
            />
            {template.samples?.length ? (
              <details className="wp-more">
                <summary>范文精读（{template.samples.length}）</summary>
                <div className="wp-more-list">
                  {template.samples.map((sample, index) => (
                    <div key={`${sample.title}_${index}`} className="wp-sample">
                      <div className="wp-sample-head">
                        <strong>{sample.title}</strong>
                        <span className="wp-chip">{sample.level}</span>
                      </div>
                      {sample.en ? <p className="wp-sample-en">{sample.en}</p> : null}
                      {sample.zh ? <p className="wp-sample-zh">{sample.zh}</p> : null}
                    </div>
                  ))}
                </div>
              </details>
            ) : null}

            {template.questions?.length ? (
              <details className="wp-more">
                <summary>真题清单（{template.questions.length}）</summary>
                <div className="wp-more-list">
                  {template.questions.map((question, index) => (
                    <div key={`${question.label}_${index}`} className="wp-question">
                      <span className="wp-chip">{question.label}</span>
                      <span>{question.promptZh}</span>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        ) : null}
      </div>

      {view === "sentences" && !isMaterial ? (
        <aside className="wp-essay-side" style={{ "--wp-theme": themeColor }}>
          <div className="wp-side-top">
            <div className="wp-side-head">
              <div>
                <span className="wp-side-kicker">替换内容</span>
                <h3>本主题挖空</h3>
              </div>
              <div className="wp-side-actions">
                {openSlots.length ? <button type="button" onClick={() => setOpenSlots([])}>全部收起</button> : null}
                <span className="wp-side-count">{openSlots.length} / {template.slots?.length || 0}</span>
              </div>
            </div>
            <nav className="wp-outline" aria-label="段落导航">
              <span className="wp-outline-label">段落定位</span>
              <div>
                {(template.blocks || []).map((block) => (
                  <button
                    key={block.seg}
                    type="button"
                    className={`wp-outline-btn wp-seg-${block.seg}`}
                    title={block.intent}
                    onClick={() => jumpToBlock(block.seg)}
                  >
                    {block.role}
                  </button>
                ))}
              </div>
            </nav>
          </div>
          {openSlots.length ? (
            <div className="wp-side-list">
              {openSlots.map((slot) => (
                <div
                  key={slot.id}
                  className={`wp-gap-item ${editing?.key === slot.key ? "is-editing" : ""}`}
                  style={slotStyle(slotColors[slot.key])}
                >
                  <div className="wp-gap-item-head">
                    <span className="wp-gap-key">{slot.key}</span>
                    {slot.key === "金句" || topicList.length <= 1 ? null : (
                      <select
                        className="wp-gap-theme-select wp-gap-theme-inline"
                        aria-label="该挖空的主题"
                        title="给这个挖空切换主题"
                        value={currentTopicIndex}
                        onChange={(event) => { setEditing(null); selectTopic(Number(event.target.value)); }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {topicList.map((topic, index) => (
                          <option key={`${topic.label || "topic"}_${index}`} value={index}>{topic.label || `话题 ${index + 1}`}</option>
                        ))}
                      </select>
                    )}
                    {slot.key === "金句" && goldOptions.length > 1 ? (
                      <select
                        className="wp-gap-theme-select"
                        aria-label="金句主题"
                        value={goldTheme}
                        onChange={(event) => setGoldTheme(event.target.value)}
                      >
                        {goldOptions.map((label) => (
                          <option key={label} value={label}>{label}</option>
                        ))}
                      </select>
                    ) : null}
                    {slot.key === "金句" ? null : (
                      <button
                        type="button"
                        className="wp-gap-edit"
                        aria-label={`编辑主题词 ${slot.key}`}
                        title="人工修改这个主题词：正文高光、跟打拼写、朗读一起同步"
                        onClick={() => (editing?.key === slot.key ? setEditing(null) : startEditSlot(slot.key))}
                      >
                        <Icon name="pencil" size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="wp-gap-close"
                      aria-label={`关闭${slot.key}`}
                      title="关闭"
                      onClick={() => setOpenSlots([])}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                  {editing?.key === slot.key ? (
                    <div className="wp-gap-edit-form">
                      <label className="wp-gap-edit-field">
                        <span>英文主题词</span>
                        <textarea
                          rows={2}
                          value={editing.en}
                          autoFocus
                          placeholder="如：lasting prosperity"
                          onChange={(event) => setEditing((prev) => ({ ...prev, en: event.target.value }))}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") { event.stopPropagation(); setEditing(null); }
                            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commitEditSlot(); }
                          }}
                        />
                      </label>
                      <label className="wp-gap-edit-field">
                        <span>中文释义（可选）</span>
                        <input
                          value={editing.zh}
                          placeholder="如：持久繁荣"
                          onChange={(event) => setEditing((prev) => ({ ...prev, zh: event.target.value }))}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") { event.stopPropagation(); setEditing(null); }
                            if (event.key === "Enter") { event.preventDefault(); commitEditSlot(); }
                          }}
                        />
                      </label>
                      <p className="wp-gap-edit-hint">改完立刻同步正文高光、跟打拼写与朗读；⌘/Ctrl + Enter 保存。</p>
                      <div className="wp-gap-edit-foot">
                        <button type="button" className="wp-gap-edit-reset" onClick={() => resetEditSlot(slot.key)}>恢复模板原词</button>
                        <span className="wp-gap-edit-spacer" />
                        <button type="button" className="wp-btn ghost" onClick={() => setEditing(null)}>取消</button>
                        <button type="button" className="wp-btn" onClick={commitEditSlot}>保存</button>
                      </div>
                    </div>
                  ) : (
                    <div
                      className={`wp-gap-item-body ${
                        slot.key === "金句"
                          ? ""
                          : String(mapping[slot.key] || "").length > 72 ? "is-long" : "is-inline"
                      } ${expandedKey === slot.key ? "is-expanded" : ""}`}
                    >
                      {slot.key === "金句" && selectedGold ? (
                        <div className="wp-gold-list">
                          <div className="wp-gold-head">
                            <span>共 {goldOptions.length || 1} 条可选</span>
                            <span className="wp-gold-count">{pickedKeys.has("金句") ? "已加入练习" : "点击加入练习"}</span>
                          </div>
                          <div className="wp-gold-item">
                            <p
                              className={`wp-gold-en ${pickedKeys.has("金句") ? "is-picked" : ""}`}
                              title="点击加入阅读并拼写；划选可加入积累本"
                              onClick={() => { if (!String(window.getSelection?.() || "").trim()) togglePicked("金句"); }}
                              onMouseUp={(event) => sidebarMarkFromEvent(event, selectedGold.en, `金句 · ${selectedGold.label || "金句"}`)}
                            >
                              {selectedGold.en}
                            </p>
                            <p className="wp-gold-zh">{selectedGold.zh}</p>
                          </div>
                        </div>
                      ) : mapping[slot.key] ? (
                        <>
                          <span
                            className={`wp-gap-fill ${pickedKeys.has(slot.key) ? "is-picked" : ""}`}
                            title="点击加入阅读并拼写；划选可加入积累本；点右上角铅笔可改词"
                            onClick={() => { if (!String(window.getSelection?.() || "").trim()) togglePicked(slot.key); }}
                            onMouseUp={(event) => sidebarMarkFromEvent(event, mapping[slot.key], `替换位 · ${slot.key}`)}
                          >
                            {mapping[slot.key]}
                          </span>
                          {slotZh(slot.key) ? <span className="wp-gap-zh">{slotZh(slot.key)}</span> : null}
                          {topicEdits[slot.key] ? <span className="wp-gap-edited-tag">已人工修改</span> : null}
                          {String(mapping[slot.key] || "").length > 72 ? (
                            <button
                              type="button"
                              className="wp-gap-more"
                              onClick={(event) => {
                                event.stopPropagation();
                                setExpandedKey((prev) => (prev === slot.key ? null : slot.key));
                              }}
                            >
                              {expandedKey === slot.key ? "收起" : "展开全文"}
                            </button>
                          ) : null}
                        </>
                      ) : <span className="wp-muted">待自由发挥：这里需要你自己填</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="wp-side-empty">
              <span className="wp-side-empty-mark" aria-hidden="true"><i /><i /><i /></span>
              <strong>从正文选择一个挖空</strong>
              <p>点击带虚线下划线的内容，对应的替换表达会显示在这里。</p>
              <span>一次展开一个挖空，点 X 收起。</span>
            </div>
          )}
        </aside>
      ) : null}

      {importOpen ? (
        <div className="wp-modal-mask" onMouseDown={(event) => { if (event.target === event.currentTarget && !importBusy) setImportOpen(false); }}>
          <div className="wp-modal wp-import-modal" role="dialog" aria-modal="true" aria-label="导入作文模板">
            <h3>导入作文模板</h3>
            <p className="wp-muted">
              粘贴讲义全文（AI 解析）或结构化 JSON；也可选择 .docx / .txt。PDF 请复制文本粘贴。
            </p>
            <label className="wp-field">
              <span>模板文本 / JSON</span>
              <textarea rows={8} value={importText} placeholder="粘贴模板讲义全文，或粘贴模板 JSON…" onChange={(event) => setImportText(event.target.value)} />
            </label>
            <div className="wp-import-row">
              <label className="wp-btn ghost wp-import-file">
                选择文件
                <input type="file" accept=".docx,.txt,.json" onChange={onPickFile} hidden />
              </label>
              <button type="button" className="wp-btn" disabled={importBusy} onClick={parseImport}>
                {importBusy ? "解析中…" : "解析"}
              </button>
              <button type="button" className="wp-btn" disabled={importBusy} onClick={autoImportRun}>
                {importBusy ? "处理中…" : "自动导入（推荐）"}
              </button>
              {importSource ? <span className="wp-muted">文件：{importSource}</span> : null}
            </div>

            {importPreview ? (
              <>
                <div className="wp-import-summary">
                  已解析：<strong>{importPreview.title}</strong> · {importPreview.sentences?.length || 0} 句 · {importPreview.slots?.length || 0} 替换位
                  {importQuality ? (
                    <span className={`wp-import-quality ${importQuality.needsReview ? "is-warn" : "is-ok"}`}>
                      质量 {importQuality.score}/100{importQuality.needsReview ? " · 需校对" : " · 可直接导入"}
                    </span>
                  ) : null}
                </div>
                {importQuality?.issues?.length ? (
                  <div className="wp-import-issues">{importQuality.issues.join("；")}</div>
                ) : null}
                {importMissingZh.missing.length ? (
                  <div className="wp-import-issues" style={{ color: "#c0392b", borderColor: "#c0392b" }}>
                    缺中文 {importMissingZh.missing.length}/{importMissingZh.total} 句（覆盖率 {importCoverage}%）
                    {importBlocked ? "，低于 80% 无法导入" : ""}
                    ，请补全 sentences[].zh：
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {importMissingZh.missing.slice(0, 8).map((item) => (
                        <li key={item.seq ?? item.id ?? item.advanced}>
                          第 {item.seq} 句：{String(item.advanced || "").slice(0, 60)}
                        </li>
                      ))}
                    </ul>
                    {importMissingZh.missing.length > 8 ? <div>…等共 {importMissingZh.missing.length} 句</div> : null}
                  </div>
                ) : null}
                <label className="wp-field">
                  <span>模板 JSON（可校对）</span>
                  <textarea rows={12} value={importJsonText} onChange={(event) => setImportJsonText(event.target.value)} />
                </label>
              </>
            ) : null}

            {importError ? <div className="wp-error">{importError}</div> : null}

            <div className="wp-modal-foot">
              <button type="button" className="wp-btn ghost" disabled={importBusy} onClick={() => setImportOpen(false)}>取消</button>
              <button
                type="button"
                className="wp-btn"
                disabled={importBusy || !importPreview || importBlocked}
                title={importBlocked ? `中文覆盖率 ${importCoverage}%，低于 80% 禁止导入` : ""}
                onClick={saveImport}
              >
                {importBusy ? "导入中…" : "确认导入"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {editOpen && template ? (
        <div className="wp-modal-mask" onMouseDown={(event) => { if (event.target === event.currentTarget && !editBusy) setEditOpen(false); }}>
          <div className="wp-modal wp-edit-modal" role="dialog" aria-modal="true" aria-label="编辑模板">
            <h3>编辑模板 · {template.title}</h3>
            <p className="wp-edit-hint">
              逐句修改中文翻译后保存；保存会以同 id 覆盖更新模板，人工编辑后的版本就是唯一版本。
              英文与结构需要大改时，用「导入模板」贴 JSON。
            </p>
            <div className="wp-edit-list">
              {editRows.map((row, index) => (
                <div key={row.id} className="wp-edit-row">
                  <div className="wp-edit-row-head">
                    <span className="wp-edit-no">{String(row.seq || index + 1).padStart(2, "0")}</span>
                    <span className="wp-edit-tag">{row.functionTag}</span>
                  </div>
                  <p className="wp-edit-en">{row.advanced}</p>
                  <textarea
                    rows={2}
                    value={row.zh}
                    placeholder="中文翻译（留空无法保存，中文覆盖率需 ≥ 80%）"
                    onChange={(event) => setEditRows((prev) => prev.map((item) => (item.id === row.id ? { ...item, zh: event.target.value } : item)))}
                  />
                </div>
              ))}
            </div>
            {error ? <div className="wp-error">{error}</div> : null}
            <div className="wp-modal-foot">
              <button type="button" className="wp-btn ghost" disabled={editBusy} onClick={() => setEditOpen(false)}>取消</button>
              <button type="button" className="wp-btn" disabled={editBusy} onClick={saveEdit}>{editBusy ? "保存中…" : "保存修改"}</button>
            </div>
          </div>
        </div>
      ) : null}

      {dialog ? (
        <div className="wp-modal-mask" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setDialog(null); }}>
          <div className="wp-modal" role="dialog" aria-modal="true" aria-label="加入写作词汇">
            <h3>加入写作词汇</h3>
            <p className="wp-edit-hint">正常情况下划选即入库、AI 自动补释义；这里仅在 AI 不可用时手动填写。</p>
            <label className="wp-field">
              <span>单词 / 词组</span>
              <input value={dialog.focus} onChange={(event) => setDialog({ ...dialog, focus: event.target.value })} />
            </label>
            <label className="wp-field">
              <span>中文释义（必填）</span>
              <input value={dialog.hintZh} placeholder="如：冷静的反思" onChange={(event) => setDialog({ ...dialog, hintZh: event.target.value })} />
            </label>
            <label className="wp-field">
              <span>例句</span>
              <textarea rows={3} value={dialog.example} onChange={(event) => setDialog({ ...dialog, example: event.target.value })} />
            </label>
            <label className="wp-field">
              <span>出自（作文 / 段落）</span>
              <input value={`${dialog.essayRef} · ${dialog.sentenceLabel}`} readOnly />
            </label>
            <label className="wp-field">
              <span>备注（可选）</span>
              <input value={dialog.note} onChange={(event) => setDialog({ ...dialog, note: event.target.value })} />
            </label>
            {error ? <div className="wp-error">{error}</div> : null}
            <div className="wp-modal-foot">
              <button type="button" className="wp-btn ghost" disabled={busy} onClick={() => setDialog(null)}>取消</button>
              <button type="button" className="wp-btn" disabled={busy} onClick={submitDialog}>{busy ? "加入中…" : "确认入库（进积累本）"}</button>
            </div>
          </div>
        </div>
      ) : null}

      {floats.map((panel) => (
        <PaperFloatCard
          key={panel.id}
          id={`writing-${panel.id}`}
          title={panel.kind === "mark" ? "写作词汇详情" : "已标记写作词汇"}
          initial={panel.initial}
          z={panel.z}
          onFocus={() => raiseFloat(panel.id)}
          onClose={() => closeFloat(panel.id)}
        >
          {panel.kind === "mark" ? (
            <MarkFloatDetail mark={resolveFloatMark(panel)} onRemove={removeMarkInFloat} />
          ) : (
            <MarkFloatList
              marks={marks}
              activeMarkId={activeMarkId}
              onOpen={(mark) => openMarkFloat(mark)}
              onRemove={removeMarkInFloat}
            />
          )}
        </PaperFloatCard>
      ))}
    </div>
  );
}