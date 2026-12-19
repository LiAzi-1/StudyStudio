'use strict';
/**
 * W8-M1 - AI 学习诊断报告（只读，不写任何业务表）。
 * 输入是英语插件已有的只读聚合（学习看板 + getStats + 分类分布 + 错词 Top），
 * 交给 AI 生成一份结构化诊断：总评 / 水平 / 优势 / 薄弱 / 建议 / 重点词 / 下一步。
 *
 * ctx = { getSnapshot, getSettings, aiStatus, aiComplete }
 * 允许 requestId（取消）与 settings（换模型重试），复用 W7 的 englishAiComplete。
 */
const ctx = { getSnapshot: null, getSettings: null, aiStatus: null, aiComplete: null };

function attach(options = {}) {
  if (options.getSnapshot) ctx.getSnapshot = options.getSnapshot;
  if (options.getSettings) ctx.getSettings = options.getSettings;
  if (options.aiStatus) ctx.aiStatus = options.aiStatus;
  if (options.aiComplete) ctx.aiComplete = options.aiComplete;
}

function aiReady() {
  let status = { available: false };
  try {
    status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false };
  } catch { status = { available: false }; }
  return Boolean(status.available && ctx.aiComplete);
}

function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

function asStrList(value, limit = 6) {
  return (Array.isArray(value) ? value : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, limit);
}

/** 把快照压成给 AI 的精简 JSON，避免把整张表塞进 prompt。 */
function compactSnapshot(snapshot = {}) {
  const overview = snapshot.overview || {};
  const stats = snapshot.stats || {};
  const categories = snapshot.categories || {};
  const wrongTop = Array.isArray(snapshot.wrongTop) ? snapshot.wrongTop.slice(0, 20) : [];
  return {
    汇总: {
      近14天复习次数: overview.totals?.reviewed ?? 0,
      近14天正确率: overview.totals?.accuracy ?? null,
      连续打卡天数: overview.streak ?? 0,
      最长连续: overview.longestStreak ?? 0,
      活跃天数: overview.activeDays ?? 0,
    },
    今日: {
      到期: stats.dueCount ?? 0,
      新词: stats.newCount ?? 0,
      已复习: stats.reviewedToday ?? 0,
      今日正确率: stats.accuracy ?? null,
      今日答对: stats.correctToday ?? 0,
    },
    词库: {
      总卡数: stats.total ?? 0,
      已熟: stats.masteredCount ?? 0,
      错词数: stats.wrongCount ?? 0,
      分类分布: categories,
    },
    复习间隔正确率: (overview.intervals || [])
      .filter((item) => item.total > 0)
      .map((item) => ({ 间隔: item.label, 次数: item.total, 正确率: item.accuracy })),
    掌握度分布: (overview.states || []).map((item) => ({ 状态: item.state, 数量: item.count })),
    错词Top: wrongTop.map((item) => ({ 词: item.word || '', 释义: item.zh || '', 错误次数: item.wrong ?? 0 })),
  };
}

/**
 * 生成学习诊断报告。
 * 返回 { ok:true, report:{ headline, level, strengths[], weaknesses[], advice[], focusWords[], nextSteps[] }, generatedAt }
 */
async function diagnose({ requestId, settings } = {}) {
  if (!ctx.getSnapshot) return { ok: false, code: 'E-RPT-AI-100', message: '诊断服务未就绪' };
  if (!aiReady()) return { ok: false, code: 'E-RPT-AI-101', message: '未配置 AI，无法生成诊断报告' };

  let snapshot = {};
  try { snapshot = ctx.getSnapshot() || {}; } catch (error) {
    return { ok: false, code: 'E-RPT-AI-102', message: error?.message || '读取学习数据失败' };
  }
  const stats = snapshot.stats || {};
  const overview = snapshot.overview || {};
  const totalCards = Number(stats.total) || 0;
  const totalReviews = Number(overview.totals?.reviewed) || 0;
  if (totalCards === 0 && totalReviews === 0) {
    return { ok: false, code: 'E-RPT-AI-103', message: '还没有学习数据，先导入词库并复习几张卡再来诊断' };
  }

  const compact = compactSnapshot(snapshot);
  const system = '你是资深的英语学习规划师。请根据学生英语词汇复习的结构化数据，写一份客观、具体、可执行的学习诊断报告。'
    + '要求：基于数据说话，不空泛；正确率低或长间隔正确率明显下滑要点明；错词Top要给出针对性建议；'
    + '语言用中文，语气像负责的私教。'
    + '严格只输出一个 JSON 对象：第一个非空白字符必须是 {，最后一个字符必须是 }；禁止输出任何解释、前后缀或 Markdown 代码块。'
    + 'JSON 结构：'
    + '{"headline":"一句话总评","level":"整体水平判断","strengths":["优势"],"weaknesses":["薄弱点"],'
    + '"advice":["可执行建议"],"focusWords":["建议重点复习的词或方向"],"nextSteps":["下一步动作"]}，'
    + '每个数组 2-5 条。';
  const user = JSON.stringify(compact);

  // 单次调用，返回 { ok, content } 或 { ok:false, code, message }
  const requestOnce = async () => {
    try {
      const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(45000) : undefined;
      const result = await ctx.aiComplete({
        system, messages: [{ role: 'user', content: user }], maxTokens: 2400, signal, requestId, settings,
      });
      if (result && result.success === false) return { ok: false, code: 'E-RPT-AI-104', message: result.error || 'AI 诊断失败' };
      return { ok: true, content: String((result && result.content) || '') };
    } catch (error) {
      if (error && (error.name === 'AbortError' || /abort/i.test(String(error.message || '')))) {
        return { ok: false, code: 'E-RPT-AI-109', message: '已取消' };
      }
      return { ok: false, code: 'E-RPT-AI-105', message: error?.message || 'AI 诊断失败' };
    }
  };

  // 模型偶尔会返回非 JSON 或截断，内部静默重试一次再报错（取消/额度类错误不重试）
  let parsed = null;
  let lastError = null;
  for (let attempt = 0; attempt < 2 && !parsed; attempt += 1) {
    const res = await requestOnce();
    if (!res.ok) {
      lastError = res;
      if (res.code === 'E-RPT-AI-109') break;
      continue;
    }
    parsed = extractJson(res.content);
  }
  if (!parsed) {
    return lastError || { ok: false, code: 'E-RPT-AI-106', message: 'AI 未返回可解析的诊断结果' };
  }

  const report = {
    headline: String(parsed.headline || '').trim(),
    level: String(parsed.level || '').trim(),
    strengths: asStrList(parsed.strengths),
    weaknesses: asStrList(parsed.weaknesses),
    advice: asStrList(parsed.advice),
    focusWords: asStrList(parsed.focusWords, 8),
    nextSteps: asStrList(parsed.nextSteps),
  };
  if (!report.headline && !report.strengths.length && !report.advice.length && !report.weaknesses.length) {
    return { ok: false, code: 'E-RPT-AI-107', message: 'AI 未给出有效诊断' };
  }
  return { ok: true, report, generatedAt: new Date().toISOString() };
}

module.exports = { attach, diagnose };
