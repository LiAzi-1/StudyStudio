// 「资料」→ 写作通用 template 的拍平逻辑（原 WritingMaterialView 内，现抽成共享模块，
// 供 WritingPane 直接在「逐句精讲」视图里渲染资料，不再单开资料阅读器）。

const DOCTYPE_LABEL = {
  translation_bank: "翻译搭配速查",
  translation_guide: "翻译技巧精讲",
  correction_report: "作文批改报告",
  material: "资料讲义",
};

const hasCJK = (text) => /[\u4e00-\u9fa5]/.test(String(text || ""));
const isEnglishLine = (text) => /[A-Za-z]{3,}/.test(String(text || "")) && !hasCJK(text);
const stripLabel = (text) => String(text || "").replace(/^[^：:]{1,6}[：:]\s*/, "").trim();

// 「低端写法」与「高级处理」标记：命中的示例只做反面/正面示范，不讲练习价值
const LOW_QUALITY_RE = /低级写法|低分写法|低端写法|错误写法|学生常见错误/;
const HIGH_QUALITY_RE = /高级处理|高级写法|更高级|满分级/;
const QUALITY_RESET_RE = /^(例子|例句|常用|常用表达|常用骨架|注意|说明|方法|骨架|提示|用法|替换|第一句|第二句|第三句|第四句)/;

export const OVERRIDE_KEY = (materialId) => `openexam:material:recite:${materialId}`;

export function readOverrides(materialId) {
  try {
    const raw = window.localStorage.getItem(OVERRIDE_KEY(materialId));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * 把「资料」拍平成写作模块通用的 template（blocks + sentences），交给 WritingEssay 渲染。
 * 同时判断每句「背诵价值」：默认要背，但学生原句/待修改（label=原句）默认不背；
 * 人工右键的取舍记录在 localStorage，覆盖默认判断。
 */
export function buildTemplate(material) {
  const overrides = readOverrides(material.id || "material");
  const blocks = [];
  const sentences = [];
  let seg = 0;
  let seq = 0;
  let cur = null;
  let pendingTips = [];
  let sectionTitle = "";
  let curQuality = "";
  let lastQ = "";
  // 遇到新标题后，下一条正文/示范句必须另起一块：否则「第 N 句 / 各组条目」会全部
  // 挂到上一块（甚至挂到上一个「讲解」正文块上，导致整段逐句批改渲染不出来）
  let pendingBreak = false;

  const beginBlock = (role, intent = "", quality = "", kind = "sentences", text = "") => {
    seg += 1;
    cur = { seg, role: (role || material.title || "资料").slice(0, 24), intent, quality, kind, text };
    blocks.push(cur);
  };
  const shortTag = () => {
    const role = (cur && cur.role) || "资料";
    return role.length > 10 ? role.slice(0, 8) : role;
  };
  const addSentence = (en, zh, tag, quality = "") => {
    const text = String(en || "").trim();
    if (!text) return;
    const q = quality === "low" ? "low" : quality === "high" ? "high" : "";
    // 低端示范 / 高级示范 / 回到正题 / 换标题：分组切换时另起一块，避免和正文混在一起；
    // 若当前块是「讲解」正文（kind=prose）或刚过了标题，也必须新起「句子块」，否则句子会被吞掉
    if (pendingBreak || q !== lastQ || !cur || cur.kind !== "sentences") {
      if (q === "low") beginBlock("低端写法（勿学）", sectionTitle, "low");
      else if (q === "high") beginBlock("高级写法（推荐）", sectionTitle, "high");
      else beginBlock(sectionTitle || material.title);
      lastQ = q;
      pendingBreak = false;
    }
    seq += 1;
    const id = `m_${seq}`;
    const label = tag === "原句" || tag === "修改" ? tag : "";
    // 背诵价值：原句 / 低端写法默认不背，其余默认要背；人工取舍优先
    let recitable = label !== "原句" && q !== "low";
    if (Object.prototype.hasOwnProperty.call(overrides, id)) recitable = Boolean(overrides[id]);
    sentences.push({
      id,
      block: cur.seg,
      seq,
      functionTag: q === "low" ? "低端写法" : (tag || shortTag()),
      label,
      quality: q,
      recitable,
      advanced: text,
      standard: text,
      basic: text,
      zh: String(zh || "").trim(),
      tips: pendingTips.slice(0, 4),
      slotsUsed: [],
    });
    pendingTips = [];
  };

  (material.blocks || []).forEach((block) => {
    if (block.type === "heading") {
      // 标题只作为分组上下文，交给首个正文/讲解/示范块，避免生成「0 句」空卡片
      sectionTitle = String(block.text || "").trim();
      pendingTips = [];
      curQuality = "";
      lastQ = ""; // 换节时断开「讲解」合并，保证本节讲解独立成段
      pendingBreak = true; // 下一个句子/正文块用这个标题当 role，另起一块
      return;
    }
    if (block.type === "note") {
      const raw = String(block.text || "").trim();
      if (LOW_QUALITY_RE.test(raw)) { curQuality = "low"; return; }
      if (HIGH_QUALITY_RE.test(raw)) { curQuality = "high"; return; }
      if (QUALITY_RESET_RE.test(raw)) curQuality = "";
      const t = stripLabel(raw);
      if (t) pendingTips.push(t);
      return;
    }
    if (block.type === "divider") return;
    if (block.type === "para") {
      if (isEnglishLine(block.text)) { addSentence(block.text, "", "", curQuality); return; }
      // 中文讲解段落 → 独立「讲解」块（正文），按原文顺序排在示例之前，不再塞进点拨
      curQuality = "";
      const text = String(block.text || "").trim();
      if (!text) return;
      if (cur && cur.kind === "prose" && lastQ === "__prose__") cur.text = `${cur.text}\n\n${text}`;
      else { beginBlock("讲解", sectionTitle, "", "prose", text); lastQ = "__prose__"; }
      return;
    }
    if (block.type === "bilingual" || block.type === "pair") {
      const q = LOW_QUALITY_RE.test(block.zh) ? "low" : HIGH_QUALITY_RE.test(block.zh) ? "high" : curQuality;
      const lines = String(block.en || "").split("\n").filter((line) => line.trim());
      lines.forEach((en) => addSentence(en, block.zh, block.label, q));
    }
  });

  return {
    id: material.id || "material",
    title: material.title || "资料讲义",
    subtitle: material.sourceDoc ? `来源：${material.sourceDoc}` : (DOCTYPE_LABEL[material.docType] || "资料讲义"),
    examLevel: DOCTYPE_LABEL[material.docType] || "资料讲义",
    themeColor: "#2f9e6f",
    blocks,
    sentences,
    slots: [],
    slotExamples: [],
    demo: { mapping: {}, mappingZh: {} },
    samples: [],
    questions: [],
    goldQuotes: [],
  };
}
