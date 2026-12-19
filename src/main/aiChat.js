'use strict';
/**
 * 合并后的 AI 助教后端：一套人设、一套动作协议、一份会话历史。
 *
 * 旧的形态里，AI 老师走 ai:chatStreamStart（只答疑），AI 助教走 assistant:chatStreamStart
 * （只做事），两套 system prompt 各自维护。这里把它们合成一个入口：
 *   - 人设与动作协议来自 assistantAgent（唯一一份）
 *   - 方法论来自 goodLearningSkill（唯一一份）
 *   - 科目 / 教材 RAG 来自 subjectContext（原老师侧逻辑）
 *   - 题目上下文来自会话锁定的 context
 * 图片沿用 assistantAgent 的挂载逻辑与识图角色回落。
 */

const assistantAgent = require('./assistantAgent.js');
const aiService = require('./ai/index.js');
const { buildSubjectBlock } = require('./subjectContext.js');
const { validateCitations } = require('./materialContext.js');
const { buildQuestionContextPrompt } = require('../shared/aiContext.js');

function resolveUnifiedRoute(settings, hasImages) {
  // 合并后默认用「老师」角色（答疑是主场景）；没有单独配置时自动回落到通用配置
  const teacher = aiService.resolveRoleSettings(settings, 'teacher');
  const base = {
    settings: teacher,
    role: 'teacher',
    model: teacher.model || '',
    fallback: false,
    warning: '',
  };
  if (!hasImages) return base;
  if (aiService.isVisionCapableSettings(teacher)) return base;

  const vision = aiService.resolveRoleSettings(settings, 'vision');
  if (vision?.apiKey && aiService.isVisionCapableSettings(vision)) {
    return {
      settings: vision,
      role: 'vision',
      model: vision.model || '',
      fallback: true,
      warning: '当前模型不能读图，本次已自动切换到「识图」模型处理图片。',
    };
  }
  return {
    ...base,
    warning: '当前模型不能读图，且没有可用的「识图」模型。图片可能无法被正确识别，请到「设置 → AI 模型」配置识图角色。',
  };
}

/**
 * 命中题号时自动带入的教材插图：只有当前/识图模型能读图时才附上，
 * 否则保持纯文字上下文，避免把图片塞给不能读图的模型导致整轮对话失败。
 * 用户自己上传的图片不受影响，仍按原逻辑发送。
 */
function mergeContextImages(settings, images, contextImages) {
  const list = Array.isArray(images) ? images : [];
  const figures = Array.isArray(contextImages) ? contextImages : [];
  if (!figures.length) return list;
  const route = resolveUnifiedRoute(settings, true);
  if (!aiService.isVisionCapableSettings(route.settings)) return list;
  return [...list, ...figures];
}

/* ------------------------------------------------------------ 输出范围判定 */

const SUMMARY_VERB = '(总结|归纳|梳理)';
const SUMMARY_OBJECT = '(知识点|考点|要点|概念|公式|结论|笔记)';
// 用户明确点名要的其它产出：出现这些词就不算「只要知识点总结」
const EXTRA_REQUEST_RE = /(拓展|延伸|扩展|补充|建议|规划|计划|例题|习题|练习|刷题|真题|推荐|书单|鼓励|下一步|学习安排)/;
// 「不要拓展 / 不要建议」是在限制范围，先把这些否定句摘掉再判定
const NEGATED_EXTRA_RE = /(不要|不用|不需要|无需|别|勿|不必)[^。；\n]{0,8}(拓展|延伸|扩展|补充|建议|规划|计划|例题|习题|练习|推荐|鼓励|下一步)/g;

/**
 * 判断这一轮用户是否只要「知识点总结」。
 * 只做轻量意图判定，不改变其它意图（讲解 / 整理 / 提问）的输出方式。
 */
function wantsKnowledgeSummaryOnly(text) {
  const source = String(text || '').trim();
  if (!source) return false;

  const cleaned = source.replace(NEGATED_EXTRA_RE, '');
  // 「只要 / 仅需…总结」「总结…知识点」「知识点总结」三种说法都算总结意图
  const explicit = new RegExp(`(只|仅|只需要|仅需|只要|只做|仅做|只给|仅给|只输出|只写|只整理)[^。；\\n]{0,16}${SUMMARY_VERB}`).test(cleaned);
  const named = new RegExp(`${SUMMARY_VERB}[^。；\\n]{0,24}${SUMMARY_OBJECT}`).test(cleaned);
  const noun = new RegExp(`${SUMMARY_OBJECT}(的)?${SUMMARY_VERB}`).test(cleaned);
  if (!explicit && !named && !noun) return false;

  // 同时还要例题 / 建议 / 计划时属于复合意图，按正常回答处理
  return !EXTRA_REQUEST_RE.test(cleaned);
}

/** 只要知识点总结时追加的硬约束：放在 system 末尾，优先级高于方法论里的扩写要求 */
const SUMMARY_ONLY_SCOPE_PROMPT = `## 本轮输出范围（最高优先级，覆盖上面的方法论与格式要求）
用户这一轮只要「知识点总结」。
- 只输出该知识点本身：定义与适用条件、关键性质或公式、必要的使用要点。结构清晰，可以直接落进笔记。
- 不追加拓展、延伸阅读、背景故事、相关知识点、例题或练习、学习建议、下一步安排、鼓励或寒暄。
- 不要为了显得完整而补充用户没问的内容；资料没覆盖的部分直接不写，不要用推测填充。
- 如果本轮调用 write_notes，笔记正文同样只写上述范围，不要写成一节课、学习计划或知识清单。
- 这一条优先于 Good Learning 方法论中关于每日学习、完整例题、举一反三和收尾建议的要求。`;

function userMessageText(message) {  const raw = message?.content ?? message?.text;
  if (typeof raw === 'string') return raw;
  if (!Array.isArray(raw)) return '';
  return raw
    .map((part) => {
      if (typeof part === 'string') return part;
      return typeof part?.text === 'string' ? part.text : '';
    })
    .join('\n');
}

/** 读取会话里保存的学科分析结果（工作台写入 context_json.analysis） */
function readSessionAnalysis(database, sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return null;
  try {
    const session = database.getAIChatSession?.(id);
    const context = session?.context_json ? JSON.parse(session.context_json) : null;
    const analysis = context?.analysis;
    return analysis && typeof analysis === 'object' ? analysis : null;
  } catch {
    return null;
  }
}

/**
 * 把工作台分析结果压成 System 里的一段记忆。
 * 后续追问直接引用，不再让模型重新读题；只有用户明确要求时才允许写笔记。
 */
function buildAnalysisMemoryBlock(analysis) {
  if (!analysis || typeof analysis !== 'object') return '';
  const question = String(analysis.question || '').trim().slice(0, 2500);
  const summary = (Array.isArray(analysis.summary) ? analysis.summary : [])
    .map((line) => String(line || '').trim())
    .filter(Boolean)
    .slice(0, 10);
  const steps = (Array.isArray(analysis.steps) ? analysis.steps : [])
    .map((step) => ({
      title: String(step?.title || '').trim().slice(0, 80),
      detail: String(step?.detail || '').trim().slice(0, 600),
      formula: String(step?.formula || '').trim().slice(0, 400),
      value: String(step?.value || '').trim().slice(0, 400),
    }))
    .filter((step) => step.title || step.detail || step.formula || step.value)
    .slice(0, 12);
  const phasors = (Array.isArray(analysis.phasors) ? analysis.phasors : [])
    .map((item) => `${item.label || ''} = ${item.magnitude ?? ''}${item.unit || ''} ∠${item.angle ?? ''}°`)
    .filter((line) => line.trim().length > 3)
    .slice(0, 16);
  const guides = (Array.isArray(analysis.guides) ? analysis.guides : []).map((line) => String(line || '').trim()).filter(Boolean).slice(0, 8);

  const body = [];
  body.push(`## 本会话已保存的学科分析结果（可直接引用）`);
  body.push('用户刚才在学科分析工作台分析过下面这道题，结果由插件读取/计算，属于本会话的既成事实。后续追问以这里为准，不要重新读题或重新画图。');
  if (question) body.push(`\n题干：\n${question}`);
  if (analysis.scenarioLabel) body.push(`\n分析方式：${String(analysis.scenarioLabel).slice(0, 160)}`);
  if (summary.length) body.push(`\n关键结论：\n${summary.map((line) => `- ${line}`).join('\n')}`);
  if (steps.length) {
    body.push('\n分析步骤：');
    steps.forEach((step, index) => {
      const head = `第 ${index + 1} 步${step.title ? ` · ${step.title}` : ''}`;
      const lines = [head];
      if (step.detail) lines.push(`  说明：${step.detail}`);
      if (step.formula) lines.push(`  依据：${step.formula}`);
      if (step.value) lines.push(`  结论：${step.value}`);
      body.push(lines.join('\n'));
    });
  }
  if (phasors.length) body.push(`\n关键相量（图中数值）：\n${phasors.map((line) => `- ${line}`).join('\n')}`);
  if (guides.length) body.push(`\n端点轨迹：\n${guides.map((line) => `- ${line}`).join('\n')}`);
  if (analysis.notice) body.push(`\n图示说明：${String(analysis.notice).slice(0, 500)}`);

  let text = body.join('\n');
  if (text.length > 9000) text = `${text.slice(0, 9000)}\n…（分析记忆已截断）`;
  text += `\n\n使用规则：
- 用户问「刚才那张图 / 第几步 / 为什么这样变」时，直接引用上面的步骤、结论和相量，不要重新读题，也不要重复整段分析。
- 只有用户明确说「记入笔记 / 存到笔记 / 写成笔记」时，才输出 write_notes 动作（kind=summary）：标题围绕本题，content 用 Markdown 整理题干、分析步骤和结论。未得到用户确认前，不要声称已经写入，也不要在正文里假装写好了。
- 用户没有提到这份分析时，不要主动展开它。`;
  return text;
}

/**
 * 会话里没有分析记忆时，回落到「同一道题」的分析缓存。
 * 这样换个会话再问同一道题，也能直接引用已有分析，不用重新读题 / 重新求解。
 */
function readQuestionAnalysis(database, questionContext) {
  const questionId = String(questionContext?.questionId || '').trim();
  if (!questionId) return null;
  try {
    const cache = database.getQuestionAnalysisCache?.({ questionId })?.cache;
    return cache?.analysis && typeof cache.analysis === 'object' ? cache.analysis : null;
  } catch {
    return null;
  }
}

function buildSystem({ database, subjectId, messages, questionContext, sessionId, diagramContext }) {
  const context = assistantAgent.buildContextSnapshot(database);
  const subjectBlock = buildSubjectBlock(subjectId, { messages });
  let system = assistantAgent.buildSystemPrompt(context, subjectBlock.text);
  const notesBlock = assistantAgent.buildNotesContext(database, { subjectId, messages });
  if (notesBlock) {
    system += `\n\n${notesBlock}`;
  }
  // 学科分析插件：只有「绑定科目 + 插件启用 + 匹配」时才注入，不适用时模型看不到
  try {
    const pluginBlock = require('./plugins/index.js').buildChatPluginPrompt(subjectId);
    if (pluginBlock) system += `\n\n${pluginBlock}`;
  } catch (error) {
    console.warn('[Plugins] 注入插件提示词失败:', error?.message || error);
  }
  if (questionContext) {
    system += `\n\n## 本次会话锁定的题目\n用户正在追问下面这道题。讲解与动作都要围绕它，不要把上下文丢掉；如果用户换了新题，以新题为准。\n\n${buildQuestionContextPrompt(questionContext)}`;
  }
  const analysisBlock = buildAnalysisMemoryBlock(
    readSessionAnalysis(database, sessionId) || readQuestionAnalysis(database, questionContext),
  );
  if (analysisBlock) {
    system += `\n\n${analysisBlock}`;
  }

  // 分析窗口正在显示的那张电路图：用户在窗口里点哪一步、改了哪些参数，
  // 答疑都要跟得上，不能只认文字题干。
  const diagram = String(diagramContext || '').trim();
  if (diagram) {
    system += `\n\n## 用户此刻在分析窗口里看到的电路图
用户正在学科分析窗口对照这张图提问（图由插件按教材等值电路规则绘制，数值为标幺值）。
回答时默认「这一步 / 这张图 / 这里的数」指的就是下面这份当前状态；不要让它退回原图或重新读题。

${diagram.slice(0, 4000)}`;
  }

  const lastUser = [...(Array.isArray(messages) ? messages : [])]
    .reverse()
    .find((message) => message?.role === 'user' || message?.type === 'user');
  const userText = userMessageText(lastUser);
  // 用户要的是「讲义 / 图文讲解」时，不能套用「只要知识点总结」的硬范围（那会把例题、变式、分步讲解都砍掉）
  if (wantsKnowledgeSummaryOnly(userText) && !LECTURE_INTENT_RE.test(userText)) {
    system += `\n\n${SUMMARY_ONLY_SCOPE_PROMPT}`;
  }
  return { system, citations: subjectBlock.citations || [], images: subjectBlock.images || [] };
}

function stripCitationMarkers(text) {
  return String(text || '').replace(/\[\[cite:\d+\]\]/g, '').replace(/【\d+】/g, '');
}

/** 组装消息：挂图片 + 把题目上下文并到本轮用户消息里 */
function buildMessages({ messages, images, questionContext }) {
  const list = (Array.isArray(messages) ? messages : []).map((message) => ({
    role: message.role === 'assistant' ? 'assistant' : 'user',
    content: stripCitationMarkers(message.content),
  }));
  if (questionContext) {
    const index = (() => {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i].role === 'user') return i;
      }
      return -1;
    })();
    if (index >= 0) {
      list[index] = {
        ...list[index],
        content: `${buildQuestionContextPrompt(questionContext)}\n\n[用户问题]\n${list[index].content}`,
      };
    }
  }
  return assistantAgent.attachImagesToMessages(list, images);
}

/* ------------------------------------------------------ 外部对话导入 */

const IMPORT_SYSTEM_PROMPT = `你是聊天记录整理助手。用户会给你一段从其它 AI 产品搬来的对话：可能是复制的纯文本、导出的文件内容，或若干张聊天截图。
请把它整理成结构化对话，只输出一个 JSON 对象，不要输出任何解释、不要加代码块以外的文字。

输出格式：
{
  "title": "12-24 字，概括这段对话在聊什么",
  "summary": "一两句话概括（可留空）",
  "topics": ["涉及的知识点或任务"],
  "messages": [
    { "role": "user", "content": "用户说的话" },
    { "role": "assistant", "content": "AI 的回复" }
  ]
}

规则：
1. 只保留真实的对话内容，删掉界面噪音：时间戳、复制 / 点赞 / 重新生成等按钮文字、模型名、网页导航、导出工具的水印。
2. role 只能是 user 或 assistant。用户发的记 user，AI 的回复记 assistant；分不清时按语气和内容判断，不要造第三种角色。
3. 逐字保留原文，不要改写、不要压缩、不要补充原文没有的信息；公式、代码块、Markdown 原样保留。
4. 同一轮被拆成多段的消息合并成一条；连续同一角色的相邻消息也合并成一条。
5. 如果给的是聊天截图，按从上到下顺序逐条抄录双方对话；看不清的写「[截图此处不清晰]」，不要猜。
6. 最多输出 200 条消息。超出时保留最近的内容，并在 summary 里注明「原文较长，已截断」。
7. 如果内容完全不是对话（空白、广告、单条公告），messages 返回空数组。`;

const MAX_IMPORT_CHARS = 24000;
const MAX_IMPORT_MESSAGES = 300;
const MAX_IMPORT_MESSAGE_CHARS = 8000;

function fallbackTitle(text) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  return source.slice(0, 24) || '导入的对话';
}

/** 只接受 user / assistant 两种角色，去掉空消息，合并相邻同角色消息 */
function normalizeImportedMessages(messages) {
  const list = (Array.isArray(messages) ? messages : [])
    .map((message) => {
      if (!message || typeof message !== 'object') return null;
      const role = String(message.role || '').trim();
      const content = String(message.content || '').trim().slice(0, MAX_IMPORT_MESSAGE_CHARS);
      if (role !== 'user' && role !== 'assistant') return null;
      if (!content) return null;
      return { role, content };
    })
    .filter(Boolean);

  const merged = [];
  for (const message of list) {
    const previous = merged[merged.length - 1];
    if (previous && previous.role === message.role) {
      previous.content = `${previous.content}\n\n${message.content}`;
    } else {
      merged.push({ ...message });
    }
  }
  return merged.slice(-MAX_IMPORT_MESSAGES);
}

/**
 * 把外部聊天记录整理成结构化对话。
 * 文本走「老师」角色，带截图时按 resolveUnifiedRoute 自动落识图模型；
 * 只做结构还原，不改写内容，落库前还要用户在预览里确认。
 */
async function structureChatLog({ settings, text, images }) {
  const rawText = String(text || '').trim();
  const imageList = Array.isArray(images) ? images.filter((item) => item?.base64) : [];
  if (!rawText && !imageList.length) {
    return { success: false, error: '没有可整理的内容：请粘贴文字、选择文件或上传截图' };
  }

  const route = resolveUnifiedRoute(settings, imageList.length > 0);
  const truncated = rawText.length > MAX_IMPORT_CHARS;
  const clipped = truncated ? rawText.slice(-MAX_IMPORT_CHARS) : rawText;

  const parts = [];
  if (clipped) {
    parts.push({ type: 'text', text: `以下是需要整理的聊天记录原文：\n\n<chat_log>\n${clipped}\n</chat_log>` });
  }
  if (imageList.length) {
    parts.push({ type: 'text', text: clipped ? '另外附上聊天截图，请把截图里的对话也按顺序补进 messages。' : '以下是聊天截图，请按从上到下的顺序逐条抄录对话。' });
  }

  const payload = assistantAgent.attachImagesToMessages(
    [{ role: 'user', content: parts.length === 1 && !imageList.length ? parts[0].text : parts }],
    imageList,
  );

  const result = await aiService.complete(route.settings, {
    system: IMPORT_SYSTEM_PROMPT,
    messages: payload,
    maxTokens: 4096,
    fast: true,
  });

  if (!result?.success) {
    return { success: false, error: result?.error || 'AI 整理失败', model: route.model, warning: route.warning };
  }

  const parsed = assistantAgent.parseLooseJSON(result.content || '');
  if (!parsed || typeof parsed !== 'object') {
    return {
      success: false,
      error: '没能从模型返回里解析出对话结构，可以重试一次，或先把原文粘贴得更干净些',
      model: route.model,
      warning: route.warning,
    };
  }

  const messages = normalizeImportedMessages(parsed.messages);
  const title = String(parsed.title || '').replace(/\s+/g, ' ').trim().slice(0, 40) || fallbackTitle(rawText);
  const topics = (Array.isArray(parsed.topics) ? parsed.topics : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, 12);

  const warning = [
    route.warning,
    truncated ? `原文超过 ${MAX_IMPORT_CHARS} 字，只整理了最近的部分。` : '',
    !messages.length ? '没有识别出有效对话，请检查原文或截图是否清晰。' : '',
  ].filter(Boolean).join(' ');

  return {
    success: messages.length > 0,
    error: messages.length ? '' : '没有识别出有效对话',
    title,
    summary: String(parsed.summary || '').trim().slice(0, 300),
    topics,
    messages,
    model: route.model,
    fallback: route.fallback,
    warning,
  };
}

/** 预览确认后一次性写入：建会话 + 逐条落消息，避免渲染层循环 IPC */
function importChatLog({ database, title, subjectId, messages }) {
  const list = normalizeImportedMessages(messages);
  if (!list.length) return { success: false, error: '没有可导入的消息' };

  const session = database.createAIChatSession({
    title: String(title || '').trim().slice(0, 60) || '导入的对话',
    subjectId: subjectId || null,
    source: 'imported',
  });

  list.forEach((message) => {
    database.addAIChatMessage({
      sessionId: session.id,
      role: message.role,
      content: message.content,
      meta: { imported: true },
      skipSubjectSync: true,
    });
  });

  try {
    require('./subjectManager.js').syncSubjectChatFile(session.id);
  } catch { /* 科目文件夹同步失败不影响导入结果 */ }

  return { success: true, sessionId: session.id, title: session.title, count: list.length };
}

/**
 * 模型抄教材图 URL 时经常写错：subjectId 少字母、协议名被截断、id 打错一位。
 * 这里按「图片 id」回到索引里纠正，纠正不了就保留原文（渲染层会退回 alt 文本）。
 */
function repairFigureUrls(subjectId, text) {
  const source = String(text || '');
  if (!subjectId || !source.includes('openexam-asset://')) return source;
  let figures = [];
  try {
    figures = require('./textbookFigures.js').loadIndex(subjectId).figures || [];
  } catch {
    return source;
  }
  if (!figures.length) return source;
  return source.replace(/openexam-asset:\/\/[^\s)"'<>]*?(p\d{4}_[A-Za-z0-9]{4,})\.jpg/gi, (match, rawId) => {
    const id = String(rawId || '');
    const exact = figures.find((figure) => figure.id === id);
    if (exact) return exact.url;
    // 同页只有一张图时按页兜底；多图时不猜，避免张冠李戴
    const page = id.slice(0, 5);
    const samePage = figures.filter((figure) => String(figure.id || '').startsWith(page));
    if (samePage.length === 1) return samePage[0].url;
    const prefixHit = figures.find((figure) => String(figure.id || '').startsWith(id.slice(0, 10)));
    return prefixHit ? prefixHit.url : match;
  });
}

// 判定「像图形 / 建模 / 图像分析题」的关键词：仅用于「当前科目缺少可用工作台插件」时给出原因提示，不改变主流程
const WORKBENCH_INTENT_RE = /电路|电机|相量|传递函数|伯德|奈氏|奈奎斯特|根轨迹|阶跃响应|零极点|方框图|信号流图|自动控制原理|等值电路|单线图|画[^。\n]{0,6}图|相频|幅频/;
// 用户明确要「讲义 / 图文讲解」的意图：此时不套用「只要知识点总结」的硬范围约束
const LECTURE_INTENT_RE = /讲义|讲稿|图文讲解|图文讲义|知识点讲义|串讲|把?这?道?题?(整理|讲|写)成[^。\n]{0,6}(讲义|课)/;

function finishResult({ result, citations, route, subjectId, messages }) {
  const parsed = assistantAgent.parseAssistantReply(result?.content || '');
  const cited = validateCitations(parsed.reply || '', citations || []);
  const content = repairFigureUrls(subjectId, cited.content);
  let action = parsed.action;
  let actionError = parsed.actionError;
  // 动作只能绑定「当前科目匹配 + 已启用」的插件，模型自报的 id 不作数
  if (action?.type === 'run_analysis_plugin') {
    let available = [];
    try {
      available = require('./plugins/index.js').forSubject(subjectId)?.plugins || [];
    } catch { /* 插件模块异常时按不可用处理 */ }
    const workbench = available.filter((plugin) => {
      const modes = Array.isArray(plugin.entry?.modes)
        ? plugin.entry.modes
        : [(plugin.kind || 'analysis') === 'practice' ? 'tab' : 'workbench'];
      return modes.includes('workbench') && (plugin.engines || []).length > 0;
    });
    if (!action.pluginId) {
      // 自动判题：只要本会话存在任一可用的工作台能力就放行，由工作台判定题型
      if (!workbench.length) {
        action = null;
        actionError = '当前科目没有可用的解题插件，已忽略这次调用';
      }
    } else if (!available.find((plugin) => plugin.id === action.pluginId)) {
      action = null;
      actionError = '该学科分析插件在当前科目不可用，已忽略这次调用';
    }
  }
  // 动作里的正文同样要修图片 URL，否则写进笔记的是一张打不开的图
  if (action?.type === 'write_notes' && Array.isArray(action.notes)) {
    const target = subjectId || action.subjectId;
    action = {
      ...action,
      notes: action.notes.map((note) => ({ ...note, content: repairFigureUrls(target, note.content) })),
    };
  }
  if (action?.type === 'edit_note' && action.content) {
    const target = subjectId || action.subjectId;
    action = { ...action, content: repairFigureUrls(target, action.content) };
  }
  // 触发原因提示（后端兜底）：本轮没有产出工作台动作，但用户这轮问的像图形 / 建模 / 图像分析题，
  // 而当前科目又没有可用的工作台插件时，直接告诉用户原因与解决办法，避免「为什么没打开工作台」的困惑。
  if (!action && !actionError && subjectId) {
    try {
      const lastUser = Array.isArray(messages)
        ? [...messages].reverse().find((message) => String(message?.role || 'user') === 'user')
        : null;
      const text = userMessageText(lastUser || {});
      if (WORKBENCH_INTENT_RE.test(text) && /(画|绘制|求|分析|判断|设计|求解|计算|相角|稳定)/.test(text)) {
        const available = require('./plugins/index.js').forSubject(subjectId)?.plugins || [];
        const hasWorkbench = available.some((plugin) => {
          const modes = Array.isArray(plugin.entry?.modes)
            ? plugin.entry.modes
            : [(plugin.kind || 'analysis') === 'practice' ? 'tab' : 'workbench'];
          return modes.includes('workbench') && (plugin.engines || []).length > 0;
        });
        if (!hasWorkbench) {
          actionError = '这道题像是需要「AI 工作台」读图 / 建模 / 图像分析的题，但当前科目还没有可用的解题插件，所以没能自动打开工作台。可到「插件管理」启用对应的绘图插件，并确认它已绑定到本会话的科目。';
        }
      }
    } catch { /* 提示失败不影响主流程 */ }
  }
  return {
    success: Boolean(result?.success),
    content,
    citations: cited.citations,
    action,
    actionError,
    role: route.role,
    model: route.model,
    fallback: route.fallback,
    warning: route.warning,
    error: result?.error || '',
  };
}

async function chat({ settings, database, messages, images, subjectId, sessionId, questionContext, diagramContext }) {
  const { system, citations, images: contextImages } = buildSystem({ database, subjectId, messages, questionContext, sessionId, diagramContext });
  const allImages = mergeContextImages(settings, images, contextImages);
  const hasImages = assistantAgent.hasImageMessages(messages) || allImages.length > 0;
  const route = resolveUnifiedRoute(settings, hasImages);
  const payload = buildMessages({ messages, images: allImages, questionContext });
  const result = await aiService.chat(route.settings, payload, { system, maxTokens: 8192 });
  return finishResult({ result, citations, route, subjectId, messages });
}

async function chatStream({ settings, database, messages, images, subjectId, sessionId, questionContext, diagramContext, onDelta, signal }) {
  const { system, citations, images: contextImages } = buildSystem({ database, subjectId, messages, questionContext, sessionId, diagramContext });
  const allImages = mergeContextImages(settings, images, contextImages);
  const hasImages = assistantAgent.hasImageMessages(messages) || allImages.length > 0;
  const route = resolveUnifiedRoute(settings, hasImages);
  const payload = buildMessages({ messages, images: allImages, questionContext });
  const result = await aiService.chatStream(route.settings, payload, {
    system,
    maxTokens: 8192,
    signal,
    onDelta: (delta) => { try { onDelta?.(delta); } catch { /* 忽略 */ } },
  });
  return finishResult({ result, citations, route, subjectId, messages });
}

module.exports = {
  resolveUnifiedRoute,
  wantsKnowledgeSummaryOnly,
  buildSystem,
  buildMessages,
  chat,
  chatStream,
  structureChatLog,
  importChatLog,
};
