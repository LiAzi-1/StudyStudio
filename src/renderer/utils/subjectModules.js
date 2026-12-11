/**
 * 错题的学科 / 知识模块归类辅助。
 *
 * 知识模块有两个来源：
 * 1. 预置科目使用固定模块编码（gaoshu / daishu / ...）；
 * 2. 自建科目使用知识清单里的「## 模块N 名称」标题，或题库中已有的 sub_category 中文名。
 * 这里只做规范化与候选生成，判断不出时返回空字符串，交给上层归入「未分类」。
 */

export const SUB_CATEGORY_NAMES = {
  xuanci: "选词填空",
  yueduan: "片段阅读",
  yuju: "语句表达",
  wenzhang: "文章阅读",
  jisuan: "数学运算",
  tuili: "数字推理",
  tuxing: "图形推理",
  dingyi: "定义判断",
  leibi: "类比推理",
  luoji: "逻辑判断",
  wenzi: "文字资料",
  biaoge: "表格资料",
  tubiao: "图形资料",
  zonghe: "综合资料",
  zengzhang: "增长率",
  zhengzhi: "政治",
  jingji: "经济",
  falv: "法律",
  keji: "科技",
  renwen: "人文",
  dili: "地理",
  gongcheng: "工程问题",
  gaoshu: "高等数学",
  daishu: "线性代数",
  gaiilv: "概率论与数理统计",
  wanxing: "完形填空",
  yuedu: "阅读理解",
  fanyi: "翻译",
  xiezuo: "英语写作",
  makesi: "马克思主义基本原理",
  maogai: "毛中特",
  shixi: "思想道德与法治",
  shiju: "形势与政策",
  major: "专业课综合",
};

const PRESET_MODULES = {
  math: [
    { value: "gaoshu", label: "高等数学" },
    { value: "daishu", label: "线性代数" },
    { value: "gaiilv", label: "概率论与数理统计" },
  ],
  english: [
    { value: "wanxing", label: "完形填空" },
    { value: "yuedu", label: "阅读理解" },
    { value: "fanyi", label: "翻译" },
    { value: "xiezuo", label: "英语写作" },
  ],
  politics: [
    { value: "makesi", label: "马克思主义基本原理" },
    { value: "maogai", label: "毛中特" },
    { value: "shixi", label: "思想道德与法治" },
    { value: "shiju", label: "形势与政策" },
  ],
  major: [{ value: "major", label: "专业课综合" }],
};

const PRESET_ALIASES = {
  gaoshu: ["gaoshu", "高等数学", "高数", "微积分"],
  daishu: ["daishu", "线性代数", "线代"],
  gaiilv: ["gaiilv", "概率论与数理统计", "概率论", "概率"],
  wanxing: ["wanxing", "完形填空"],
  yuedu: ["yuedu", "阅读理解", "阅读"],
  fanyi: ["fanyi", "翻译"],
  xiezuo: ["xiezuo", "英语写作", "写作", "作文"],
  makesi: ["makesi", "马克思主义基本原理", "马原"],
  maogai: ["maogai", "毛中特", "毛泽东思想和中国特色社会主义理论体系"],
  shixi: ["shixi", "思想道德与法治", "思修"],
  shiju: ["shiju", "形势与政策", "时政"],
  major: ["major", "专业课综合", "专业课"],
};

const normalizeText = (value) => String(value || "")
  .replace(/[\s（）()【】\[\]、,，.。:：;；\-—_/]/g, "")
  .toLowerCase();

export function moduleLabelOf(value) {
  const key = String(value || "").trim();
  if (!key || key === "__uncategorized__") return "未分类";
  if (SUB_CATEGORY_NAMES[key]) return SUB_CATEGORY_NAMES[key];
  for (const modules of Object.values(PRESET_MODULES)) {
    const hit = modules.find((module) => module.value === key);
    if (hit) return hit.label;
  }
  return key;
}

/** 从知识清单正文里解析 `## 模块N 名称（第 x–y 页）`，拿不准就跳过 */
export function parseInventoryModules(summary) {
  const text = String(summary || "");
  if (!text) return [];
  const list = [];
  const seen = new Set();
  const pattern = /^#{2,4}\s*模块\s*\d*\s*(.+)$/gm;
  let match;
  while ((match = pattern.exec(text))) {
    const label = String(match[1] || "")
      .replace(/（\s*第[^）]*页\s*）/g, "")
      .replace(/\(\s*第[^)]*页\s*\)/g, "")
      .replace(/（\s*页码待核\s*）/g, "")
      .replace(/[。；;，,\s]+$/g, "")
      .trim();
    if (!label) continue;
    const key = normalizeText(label);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ value: label, label });
    if (list.length >= 80) break;
  }
  return list;
}

const mergeOptions = (...groups) => {
  const map = new Map();
  groups.flat().forEach((item) => {
    const value = String(item?.value || "").trim();
    if (!value || value === "__uncategorized__") return;
    if (!map.has(value)) map.set(value, { value, label: item.label || moduleLabelOf(value) });
  });
  return [...map.values()];
};

/** 某个学科可选的模块：预置模块 + 知识清单标题 + 题库 / 错题里已有的模块 */
export function moduleOptionsForSubject(subject, extraValues = []) {
  const category = String(subject?.categoryKey || "").trim();
  const preset = PRESET_MODULES[category] || [];
  const inventory = parseInventoryModules(subject?.knowledgeSummary || "");
  const extras = (Array.isArray(extraValues) ? extraValues : [])
    .map((value) => String(value || "").trim())
    .filter((value) => value && value.toLowerCase() !== "general" && value !== "__uncategorized__")
    .map((value) => ({ value, label: moduleLabelOf(value) }));
  const normalizedInventory = category
    ? inventory.map((item) => {
      const hit = preset.find((module) => normalizeText(module.label) === normalizeText(item.label));
      return hit ? { value: hit.value, label: hit.label } : item;
    })
    : inventory;
  return mergeOptions(category ? preset : [], normalizedInventory, extras);
}

/**
 * 把模型 / 用户给的模块名规范成可写库的值。
 * 预置科目只接受固定模块编码或其别名；自建科目优先匹配知识清单标题。
 * 匹配不上或存在歧义时返回空字符串，不硬猜。
 */
export function normalizeModuleValue(raw, subject) {
  const text = String(raw || "").trim();
  if (!text || text.toLowerCase() === "general") return "";
  const category = String(subject?.categoryKey || "").trim();
  if (category) {
    const preset = PRESET_MODULES[category] || [];
    const hit = preset.find((module) => (
      module.value === text
      || module.label === text
      || (PRESET_ALIASES[module.value] || []).some((alias) => normalizeText(alias) === normalizeText(text))
    ));
    return hit?.value || "";
  }

  const inventory = parseInventoryModules(subject?.knowledgeSummary || "");
  if (!inventory.length) return text.slice(0, 80);
  const normalized = normalizeText(text);
  const exact = inventory.find((module) => normalizeText(module.value) === normalized || normalizeText(module.label) === normalized);
  if (exact) return exact.value;
  const partial = inventory.filter((module) => {
    const candidate = normalizeText(module.value);
    return candidate && (normalized.includes(candidate) || candidate.includes(normalized));
  });
  return partial.length === 1 ? partial[0].value : "";
}

export function subjectKeyOf(subject) {
  if (!subject) return "";
  return subject.categoryKey ? `cat:${subject.categoryKey}` : `subject:${subject.id}`;
}

export function categoryOfSubjectKey(key) {
  const text = String(key || "");
  if (text.startsWith("cat:")) return text.slice(4);
  if (text.startsWith("subject:")) return text;
  return "";
}
