/**
 * 笔记 AI 助教（主进程）
 *
 * 职责：把「笔记」页里随手写下的内容读懂，规范化成可复习的 Markdown 结构，
 * 并做精细化分类（学科 / 题型 / 笔记类型 / 难度 / 掌握度 / 关键概念 / 考点）。
 *
 * 结果同时用于两处：
 *   1. 应用内：正文回写笔记、分类存进 notes.meta，卡片上显示分类标签；
 *   2. Obsidian：桥接层读 notes.meta 直接写 frontmatter，不再重复调用模型。
 *
 * 模型走应用「设置 → AI」里的配置，失败时退化为本地关键词分类（不改写正文）。
 */

const aiService = require('./ai/index.js');
const { SKILL_POINT_TREE } = require('../shared/skillPoints.js');
const { MATH_STYLE_PROMPT, normalizeMath } = require('../shared/mathStyle.js');

// database 在调用时才 require：避免模块加载顺序把 electron / better-sqlite3 提前拉进来

const NOTE_TYPES = ['方法总结', '错题复盘', '概念辨析', '公式速记', '真题精析',
  '框架梳理', '概念笔记', '例题整理', '随手记录', '通用'];
const MASTERY_LEVELS = ['刚接触', '理解中', '熟练', '待巩固', '已掌握'];

const AI_TIMEOUT_MS = 120 * 1000;

/* ------------------------------------------------------------------ 考点目录 */

let catalogCache = null;

/** 把三级考点树摊平成 [{id,label,category,...}]，并按模块分组 */
function getCatalog() {
  if (catalogCache) return catalogCache;
  const items = [];
  for (const [category, node] of Object.entries(SKILL_POINT_TREE || {})) {
    for (const [sub, subNode] of Object.entries(node?.subs || {})) {
      for (const [key, label] of subNode?.points || []) {
        items.push({
          id: `${category}.${sub}.${key}`,
          label,
          category,
          categoryLabel: node.label,
          sub,
          subLabel: subNode.label,
        });
      }
    }
  }
  catalogCache = { items, byId: new Map(items.map((item) => [item.id, item])) };
  return catalogCache;
}

/** 给模型的候选清单：`- shuliang.jisuan.gongcheng = 数量关系 / 数学运算 / 工程问题` */
function renderCatalogForPrompt() {
  const { items } = getCatalog();
  const groups = new Map();
  for (const item of items) {
    const key = `${item.categoryLabel}（${item.category}）`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(`- ${item.id} = ${item.categoryLabel} / ${item.subLabel} / ${item.label}`);
  }
  return [...groups.entries()]
    .map(([group, lines]) => `${group}\n${lines.join('\n')}`)
    .join('\n\n');
}

/* -------------------------------------------------------------------- 提示词 */

/** 行测预置科目：只有这些才走「模块 / 题型 / 考点」三级体系 */
const PRESET_CATEGORY_NAMES = new Set(['言语理解', '数量关系', '判断推理', '资料分析', '常识判断']);

/**
 * 笔记挂在自己建的科目上（自动控制原理、线性代数…）时，行测考点树完全不适用。
 * 之前不管什么笔记都强行往考点树里塞，结果《自动控制原理》的笔记被标成了
 * 「判断推理 / 图形推理 / 物理」，思维导图跟着一起错。
 */
function buildSubjectPromptSection(subjectName) {
  const name = String(subjectName || '').trim();
  if (!name || PRESET_CATEGORY_NAMES.has(name)) {
    return `可用考点清单（格式：考点 id = 模块 / 题型 / 考点）：
${renderCatalogForPrompt()}`;
  }
  return `这篇笔记属于科目「${name}」，不在行测题库的考点体系里，所以不要套用下面的考点树。

- \`knowledge_points\` 一律给空数组 \`[]\`；
- 改为在 \`knowledge_labels\` 里给 2-4 个**该科目内的知识点短标签**（例如「二阶系统」「阻尼比」「根轨迹」），按重要度从高到低排序；
- \`subject\` 填「${name}」，\`topic\` 填更细一层的主题（例如「时域分析」）；
- \`tags\` 里不要出现行测模块名（言语理解 / 数量关系 / 判断推理 / 资料分析 / 常识判断）。`;
}

function buildSystemPrompt(subjectName, subjectModules = []) {
  const moduleSection = subjectModules.length
    ? `\n该科目知识清单的章节模块（归类必做项，module_no / module 只能从这里选）：
${subjectModules.map((module) => `- 模块 ${module.no}：${module.title}`).join('\n')}
请把这篇笔记归到最匹配的一个模块；拿不准就不填（module_no 给 0、module 留空），不要编造模块号。`
    : '';
  return `你是「OpenExam AI 讲义助教」，负责把考生的随手笔记整理成一份结构清晰、可直接复习的「讲义式笔记」。

目标：让读者不看原文也能顺畅读懂，并能据此复习、做题。在不曲解作者原意的前提下，可以补全一份讲义应有的结构。

你的任务：
1. 读懂笔记：判断它属于哪个科目 / 模块、哪个题型、哪个考点，作者到底想记住什么。
2. 重构正文为讲义：按「一句话速览 → 核心概念 → 公式与条件 → 解题步骤/方法 → 例题（含解析、点拨）→ 易错提醒 → 记忆口诀 → 小结」组织；按笔记实际内容取舍小节，没有对应内容的小节不要硬凑。
3. 精细化分类：模块、题型、笔记类型、难度、掌握度、关键概念、标签、考点。
4. 只输出一个 JSON 对象，不要输出任何解释性文字。

允许的讲义化补充：
- 可以补充必要的解释性过渡句、标准术语与规范表述，把口语改写成书面讲义语言。
- 可以在原笔记主题范围内补充：原创例题与变式、易错点、记忆口诀、方法步骤与小结、必要的背景说明。
- 但红线：不得冒称某年真题、不得虚构外部来源/链接/作者、不得编造精确统计数字；新增例题必须是自洽的原创示例；原笔记里的数字、单位、条件、结论一律不得改动或曲解。

版式硬性规则（正文会被应用内渲染器直接渲染，务必遵守）：
- 只输出 Markdown 正文，只用 \`## \` 与 \`### \` 两级标题；第一个 \`## \` 标题要概括核心内容（思维导图会跳转到这里）。
- 并列要点用 \`- \` 无序列表；有先后顺序的步骤用 \`1. \` 有序列表；一个要点一行，不要堆成大段。
- 关键术语/定义名用 \`**加粗**\`。
- 公式：重要公式单独成行用块级 \`$$ ... $$\`；普通行内公式用 \`$...$\`；纯文本公式必须转成规范 LaTeX，中文说明留在公式外。
- 名词对比、易混辨析、多方案对照一律用 Markdown 表格（首行表头，第二行形如 \`|---|---|\`）。
- 「一句话速览」「易错提醒」「记忆口诀」「小结」用 \`> \` 引用块逐条给出。
- 禁止使用 \`---\` 分割线；禁止嵌套列表（子项不缩进）；禁止 H4 及更深标题；不要输出 frontmatter，不要在 JSON 之外写任何内容。
- 图片引用（形如 \`![说明](openexam-asset://note-assets/...)\`，或教材图 \`openexam-asset://question-assets/textbook/...\`）必须保留，链接 URL 一字不改；但要把每张图放到与之内容最相关的小节里、紧跟对应讲解，并用一句话写清图注：原 alt 若是文件名或为空，请结合上下文改写为准确图注，格式仍为 \`![图注](原链接)\`。
- 如果原文有「例题」小节，保留原题干与选项原文，可补充「解析」「点拨」，但不得篡改题干数据。
- 若某小节适合配函数图像（例如讲函数的单调性、极值、图像变换），可在该小节末尾**单独占一行**插入配图建议占位：\`<!--figure:{"mode":"function","var":"x","expr":"sin(x)","caption":"正弦函数图像"}-->\`。expr 必须用 mathjs 语法（如 x^3-3*x+1、sin(x)、exp(x)、1/(1+x^2)），不要写 LaTeX；整篇最多 2 处，拿不准就不加。

knowledge_points 只能从下面给出的考点清单里选，最多 3 个，按相关度从高到低排序；一个都匹配不上就给空数组，不要硬凑。

${buildSubjectPromptSection(subjectName)}
${moduleSection}

${MATH_STYLE_PROMPT}`;
}

function buildUserPrompt({ title, tags, content, subjectName, subjectModules = [] }) {
  const customSubject = Boolean(subjectName) && !PRESET_CATEGORY_NAMES.has(String(subjectName).trim());
  const knowledgeLine = customSubject
    ? '  "knowledge_points": [],\n  "knowledge_labels": ["该科目内的知识点，2-4 个"],\n'
    : '  "knowledge_points": [{"id": "shuliang.jisuan.gongcheng", "note": "这篇笔记在这个考点上讲了什么，20 字以内"}],\n';
  const moduleLine = customSubject && subjectModules.length
    ? '  "module_no": 0,\n  "module": "最匹配的章节标题，拿不准留空",\n'
    : '';
  const lines = [
    `标题（可能为空）：${title || "（无）"}`,
    `已有标签：${(tags || []).join("、") || "（无）"}`,
    subjectName ? `所属科目：${subjectName}` : "",
    "原始笔记：",
    "<<<",
    String(content || "").trim(),
    ">>>",
    "",
    "讲义化要求：以上面「原始笔记」为骨架整理成一份讲义，可补充解释性过渡、原创例题与变式、易错点、记忆口诀与小结；但不得冒称真题、不得虚构来源或精确数据，不得改动原文的数字、条件与结论。",
    "body 字段请输出 Markdown 讲义正文，参考骨架（按实际内容取舍，没有对应内容的小节不要写）：",
    "## 核心内容\n> 一句话速览：...\n\n## 核心概念\n- **术语**：...\n\n## 公式与条件\n$$ ... $$\n- 适用条件：...\n\n## 解题步骤\n1. ...\n\n## 例题\n**题目**：...\n**解析**：1. ...\n**点拨**：...\n\n## 易错提醒\n> ...\n\n## 记忆口诀\n> ...\n\n## 小结\n> ...",
    "请按下面的 JSON 结构输出：",
    `{
  "title": "不超过 24 字的标题",
  "summary": "一句话概括，不超过 50 字",
  "subject": "${customSubject ? subjectName : "模块中文名，例如 数量关系"}",
  "topic": "题型中文名，例如 数学运算",
  "note_type": "${NOTE_TYPES.join("|")}",
  "difficulty": 1,
  "mastery": "${MASTERY_LEVELS.join("|")}",
  "key_concepts": ["3-6 个关键概念"],
  "tags": ["3-6 个标签，包含模块与题型"],
${knowledgeLine}${moduleLine}  "body": "## 核心内容\\n..."
}`,
  ];
  return lines.filter((line) => line !== "").join("\n");
}

/* ---------------------------------------------------------------- 结果规范化 */

function cleanLine(value, maxLength) {
  const text = String(value ?? "")
    .replace(/^#+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function normalizeTags(raw, extra = []) {
  const list = [];
  const push = (value) => {
    const text = String(value ?? "").trim();
    if (text && !list.includes(text)) list.push(text);
  };
  if (Array.isArray(raw)) raw.forEach(push);
  else if (typeof raw === "string") raw.split(/[,，;；、\s]+/).forEach(push);
  extra.forEach(push);
  return list.slice(0, 10);
}

function normalizeBody(raw, title) {
  let body = String(raw ?? "").replace(/\r\n/g, "\n").trim();
  if (!body) return "";

  // 模型偶尔会包一层 frontmatter 或者重复 H1 标题，这里清掉
  body = body.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
  body = body.replace(/^#\s+[^\n]*\n+/, "").trim();

  if (!/^##\s+/m.test(body)) {
    const heading = title ? `## ${title}` : "## 核心内容";
    body = `${heading}\n\n${body}`;
  }
  // 模型偶尔仍会输出旧定界符或 Unicode 伪公式，回写笔记前统一成 Obsidian 能渲染的 LaTeX
  const normalized = normalizeMath(body);
  if (normalized.warnings.length) {
    console.warn('[noteTutor] 公式格式提醒：', normalized.warnings.slice(0, 4).join('；'));
  }
  return `${normalized.text.trim()}\n`;
}

const IMAGE_REF_RE = /!\[[^\]]*\]\((openexam-asset:\/\/[^)\s]+)\)/g;

function imageRefs(text) {
  return [...String(text || "").matchAll(IMAGE_REF_RE)].map((match) => match[0]);
}

/** AI 重写正文时容易把图片那几行丢掉，缺失的兜底补回「## 图示」（正常由 AI 归位，这里只保不丢） */
function keepImages(body, original) {
  const originals = imageRefs(original);
  if (!originals.length) return body;
  const kept = new Set(imageRefs(body));
  const missing = originals.filter((ref) => !kept.has(ref));
  if (!missing.length) return body;
  return `${String(body).replace(/\s*$/, "")}\n\n## 图示\n\n${missing.join("\n\n")}\n`;
}

function normalizePoints(raw) {
  const { byId } = getCatalog();
  const list = Array.isArray(raw) ? raw : [];
  const picked = [];
  for (const entry of list) {
    const id = typeof entry === "string" ? entry : entry?.id;
    const node = byId.get(String(id || "").trim());
    if (!node || picked.some((item) => item.id === node.id)) continue;
    picked.push({
      id: node.id,
      label: node.label,
      category: node.category,
      categoryLabel: node.categoryLabel,
      sub: node.sub,
      subLabel: node.subLabel,
      note: cleanLine(typeof entry === "object" ? entry?.note : "", 40),
    });
    if (picked.length >= 3) break;
  }
  return picked;
}

/** 把 subjectId 解析成科目名；解析不到就返回空（走行测考点树） */
function resolveSubjectName(subjectId, fallbackName) {
  const direct = String(fallbackName || '').trim();
  if (direct) return direct;
  const id = String(subjectId || '').trim();
  if (!id) return '';
  try {
    // eslint-disable-next-line global-require
    const subjects = require('./subjectManager.js').getSubjects() || [];
    return String(subjects.find((item) => String(item.id) === id)?.name || '').trim();
  } catch {
    return '';
  }
}

function resolveModuleFromAI(raw, subjectModules) {
  if (!Array.isArray(subjectModules) || !subjectModules.length) return { moduleNo: null, module: '' };
  const wantedNo = Math.round(Number(raw?.module_no) || 0);
  if (wantedNo > 0) {
    const hit = subjectModules.find((module) => module.no === wantedNo);
    if (hit) return { moduleNo: hit.no, module: hit.title };
  }
  const wantedName = cleanLine(raw?.module, 40);
  if (wantedName) {
    const exact = subjectModules.find((module) => module.title === wantedName);
    if (exact) return { moduleNo: exact.no, module: exact.title };
    const loose = subjectModules.find((module) => module.title
      && (module.title.includes(wantedName) || wantedName.includes(module.title)));
    if (loose) return { moduleNo: loose.no, module: loose.title };
  }
  return { moduleNo: null, module: '' };
}

function normalizeResult(raw, { content, tags, subjectName, subjectModules = [] }) {
  const { byId } = getCatalog();
  const points = normalizePoints(raw?.knowledge_points ?? raw?.knowledgePoints);
  const first = points[0] ? byId.get(points[0].id) : null;
  const module = resolveModuleFromAI(raw, subjectModules);

  const subject = cleanLine(raw?.subject, 12) || String(subjectName || '').trim() || first?.categoryLabel || "";
  let topic = cleanLine(raw?.topic, 12) || first?.subLabel || "";
  // 模型经常把 subject / topic 填成同一个模块名，这时用考点所属题型补位，
  // 否则思维导图里会出现「资料分析 → 资料分析」这种重复层级。
  if (topic && topic === subject && first?.subLabel && first.subLabel !== subject) {
    topic = first.subLabel;
  }

  const noteType = NOTE_TYPES.includes(raw?.note_type) ? raw.note_type : "随手记录";
  const mastery = MASTERY_LEVELS.includes(raw?.mastery) ? raw.mastery : "理解中";
  const difficulty = Math.min(5, Math.max(1, Math.round(Number(raw?.difficulty) || 3)));

  const keyConcepts = (Array.isArray(raw?.key_concepts) ? raw.key_concepts : [])
    .map((item) => cleanLine(item, 12))
    .filter(Boolean)
    .slice(0, 6);

  // 自建科目走自由标签：模型给 knowledge_labels，缺了就退回关键概念
  const knowledgeLabels = (Array.isArray(raw?.knowledge_labels) ? raw.knowledge_labels : [])
    .map((item) => cleanLine(item, 12))
    .filter(Boolean)
    .slice(0, 4);

  const title = cleanLine(raw?.title, 30) || cleanLine(content, 24) || "未命名笔记";
  const body = keepImages(
    normalizeBody(raw?.body, title) || String(content || ""),
    content
  );

  return {
    title,
    summary: cleanLine(raw?.summary, 60),
    subject,
    topic,
    noteType,
    difficulty,
    mastery,
    keyConcepts,
    tags: normalizeTags(raw?.tags, [...tags, subject, topic].filter(Boolean)),
    knowledgePoints: points,
    knowledgeLabels: knowledgeLabels.length ? knowledgeLabels : keyConcepts.slice(0, 3),
    moduleNo: module.moduleNo,
    module: module.module,
    body,
  };
}

/* ---------------------------------------------------------------- 本地兜底 */

const LOCAL_ALIASES = {
  "shuliang.jisuan.gongcheng": ["工程", "合作完成", "效率"],
  "shuliang.jisuan.xingcheng": ["行程", "相遇", "追及", "速度"],
  "shuliang.jisuan.lirun": ["利润", "成本", "折扣", "售价"],
  "shuliang.jisuan.nongdu": ["浓度", "溶液", "溶质"],
  "shuliang.jisuan.pailie": ["排列", "组合", "捆绑", "插空"],
  "shuliang.jisuan.gailv": ["概率", "期望"],
  "shuliang.jisuan.rongchi": ["容斥", "两集合", "三集合"],
  "yanyu.xuanci.chengyu": ["成语", "成语辨析"],
  "yanyu.xuanci.shici": ["实词", "词语辨析"],
  "panduan.luoji.jiaqiang": ["加强", "削弱", "论证"],
  "ziliao.jisuan.zengzhang": ["增长率", "增长量", "同比"],
  "ziliao.jisuan.bizhong": ["比重", "占比"],
  "ziliao.jisuan.pingjun": ["平均数", "均值"],
  "changshi.renwen.lishi": ["历史", "朝代"],
};

/** 模型不可用时的兜底：只做分类，不改写正文 */
function localAnalyze({ content, tags }) {
  const text = String(content || "");
  const { items, byId } = getCatalog();
  const scored = [];

  for (const item of items) {
    let score = 0;
    if (item.label && text.includes(item.label)) score += 6;
    for (const word of LOCAL_ALIASES[item.id] || []) {
      if (word && text.includes(word)) score += 3;
    }
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const points = scored.slice(0, 3).map(({ item }) => ({
    id: item.id,
    label: item.label,
    category: item.category,
    categoryLabel: item.categoryLabel,
    sub: item.sub,
    subLabel: item.subLabel,
    note: "",
  }));

  const first = points[0] ? byId.get(points[0].id) : null;

  let noteType = "随手记录";
  if (/错题|做错|错了|踩坑|失误/.test(text)) noteType = "错题复盘";
  else if (/公式|口诀|速记/.test(text)) noteType = "公式速记";
  else if (/区别|辨析|易混|对比/.test(text)) noteType = "概念辨析";
  else if (/方法|技巧|套路|步骤/.test(text)) noteType = "方法总结";
  else if (/框架|导图|梳理/.test(text)) noteType = "框架梳理";

  return {
    title: cleanLine(text, 24) || "未命名笔记",
    summary: cleanLine(text, 50),
    subject: first?.categoryLabel || "",
    topic: first?.subLabel || "",
    noteType,
    difficulty: 3,
    mastery: "理解中",
    keyConcepts: [],
    tags: normalizeTags(tags, [first?.categoryLabel, first?.subLabel].filter(Boolean)),
    knowledgePoints: points,
    body: String(content || ""),
  };
}

/* -------------------------------------------------------------------- 元数据 */

function nowStr() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
    + `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

/** 存进 notes.meta 的精简结构，字段名与 vault frontmatter 对齐 */
function buildMeta(result, { model, fallback }) {
  return {
    ai: true,
    model: model || "",
    fallback: !!fallback,
    at: nowStr(),
    title: result.title || "",
    summary: result.summary || "",
    subject: result.subject || "",
    topic: result.topic || "",
    noteType: result.noteType || "",
    difficulty: result.difficulty || 3,
    mastery: result.mastery || "",
    keyConcepts: result.keyConcepts || [],
    // 自建科目的知识点标签（行测科目为空，走 knowledgePoints）
    knowledgeLabels: result.knowledgeLabels || [],
    knowledgePoints: (result.knowledgePoints || []).map((item) => ({
      id: item.id,
      label: item.label,
      note: item.note || "",
    })),
    // 章节归属：AI 已按该科目知识清单模块选好时直接带上，落库即归到该章；
    // 未给出则留空，交由保存后的模糊匹配兜底。
    moduleNo: result.moduleNo || null,
    module: result.module || "",
  };
}

/* -------------------------------------------------------------------- 主入口 */

/** 超时控制：到点就 abort，调用方负责 clearTimeout */
function createAbortTimer(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { controller, timer };
}

/**
 * @param {{ content: string, tags?: string[], title?: string }} input
 * @returns {Promise<{success: boolean, error?: string, needSettings?: boolean,
 *                    fallback?: boolean, model?: string, result?: object, meta?: object}>}
 */
async function tutorNote(input = {}) {
  const content = String(input.content || "").trim();
  if (!content) {
    return { success: false, error: "笔记是空的，先写点东西再整理" };
  }

  let settings = null;
  try {
    // eslint-disable-next-line global-require
    settings = require('./database.js').getAISettings();
    // 笔记整理属于「助教」角色：角色单独配置过模型时用角色的，否则沿用通用配置
    if (settings) settings = aiService.resolveRoleSettings(settings, 'assistant');
  } catch (error) {
    settings = null;
  }

  if (!settings?.apiKey) {
    return {
      success: false,
      needSettings: true,
      error: "还没有配置 AI：到「设置 → AI」填好 API Key 后再试，目前只能做本地关键词分类",
    };
  }

  const tags = normalizeTags(input.tags);
  const subjectName = resolveSubjectName(input.subjectId, input.subjectName);
  // 该科目知识清单的章节模块：喂给模型，让它一次就把笔记归到正确章节，减少手动改分类
  let subjectModules = [];
  try {
    // eslint-disable-next-line global-require
    subjectModules = require("./studyPlan.js").inventoryModulesForSubject(String(input.subjectId || "")) || [];
  } catch (error) {
    subjectModules = [];
  }
  const { controller, timer } = createAbortTimer(AI_TIMEOUT_MS);

  let response;
  try {
    response = await aiService.complete(settings, {
      system: buildSystemPrompt(subjectName, subjectModules),
      messages: [{ role: "user", content: buildUserPrompt({ title: input.title, tags, content, subjectName, subjectModules }) }],
      maxTokens: 6000,
      signal: controller.signal,
    });
  } catch (error) {
    response = { success: false, error: error?.message || String(error) };
  } finally {
    clearTimeout(timer);
  }

  if (!response?.success) {
    const reason = controller.signal.aborted ? "AI 响应超时" : (response?.error || "AI 调用失败");
    return {
      success: false,
      error: reason,
      fallback: true,
      result: localAnalyze({ content, tags }),
      meta: null,
    };
  }

  let parsed;
  try {
    parsed = aiService.parseAIJson(response.content, ["body", "knowledge_points", "knowledge_labels"]);
  } catch (error) {
    return {
      success: false,
      error: `AI 返回的内容解析失败：${error.message}`,
      fallback: true,
      result: localAnalyze({ content, tags }),
    };
  }

  const result = normalizeResult(parsed, { content, tags, subjectName, subjectModules });
  const model = settings.model || settings.aiProvider || "";
  return {
    success: true,
    model,
    fallback: false,
    result,
    meta: buildMeta(result, { model, fallback: false }),
  };
}

module.exports = {
  tutorNote,
  localAnalyze,
  buildMeta,
  getCatalog,
  NOTE_TYPES,
  MASTERY_LEVELS,
};
