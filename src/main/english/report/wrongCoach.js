'use strict';
/**
 * W8-M2 - 错词本 AI 诊断（只读，不写任何业务表）。
 * 针对单个反复出错的词，讲清「错因 / 记忆法 / 易混点」，帮学生把错词啃下来。
 * 写库仍走现有判分（submitReview 答对自动 resolved_at），AI 只负责分析与提示，形成闭环但不碰数据。
 *
 * ctx = { getSettings, aiStatus, aiComplete }，允许 requestId（取消）与 settings（换模型重试）。
 */
const ctx = { getSettings: null, aiStatus: null, aiComplete: null };

function attach(options = {}) {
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

/** 错词诊断：返回 { ok, reason, memory, confused[] }。 */
async function explain({ focus, hintZh, pitfall, example, wrongCount, requestId, settings } = {}) {
  const word = String(focus || '').trim();
  if (!word) return { ok: false, code: 'E-WRONG-AI-101', message: '缺少词条' };
  if (!aiReady()) return { ok: false, code: 'E-WRONG-AI-100', message: '未配置 AI，无法诊断' };

  const system = '你是耐心的英语老师。学生这个词反复出错，请帮他把这个词吃透：'
    + '①错在哪里（可能是词义、搭配、语法、拼写或中式英语）；②给一个顺口的记忆法/联想；③列出容易混淆的近义词/形近词及区分点。'
    + '用中文，简明实用。严格只输出一个 JSON 对象：第一个非空白字符必须是 {，最后一个字符必须是 }；禁止输出解释或 Markdown。'
    + '结构：{"reason":"错因讲解","memory":"记忆法","confused":["易混点1","易混点2"]}，confused 可为空数组。';
  const user = JSON.stringify({
    词: word,
    释义: String(hintZh || '').slice(0, 200),
    易错提示: String(pitfall || '').slice(0, 200),
    例句: String(example || '').slice(0, 300),
    累计错误次数: Number(wrongCount) || 0,
  });

  const requestOnce = async () => {
    try {
      const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined;
      const result = await ctx.aiComplete({
        system, messages: [{ role: 'user', content: user }], maxTokens: 800, fast: true, signal, requestId, settings,
      });
      if (result && result.success === false) return { ok: false, code: 'E-WRONG-AI-102', message: result.error || 'AI 诊断失败' };
      return { ok: true, content: String((result && result.content) || '') };
    } catch (error) {
      if (error && (error.name === 'AbortError' || /abort/i.test(String(error.message || '')))) {
        return { ok: false, code: 'E-WRONG-AI-109', message: '已取消' };
      }
      return { ok: false, code: 'E-WRONG-AI-103', message: error?.message || 'AI 诊断失败' };
    }
  };

  let parsed = null;
  let lastError = null;
  for (let attempt = 0; attempt < 2 && !parsed; attempt += 1) {
    const res = await requestOnce();
    if (!res.ok) { lastError = res; if (res.code === 'E-WRONG-AI-109') break; continue; }
    parsed = extractJson(res.content);
  }
  if (!parsed) return lastError || { ok: false, code: 'E-WRONG-AI-104', message: 'AI 未返回可解析的诊断结果' };

  const reason = String(parsed.reason || '').trim();
  const memory = String(parsed.memory || '').trim();
  const confused = (Array.isArray(parsed.confused) ? parsed.confused : [])
    .map((item) => String(item || '').trim()).filter(Boolean).slice(0, 5);
  if (!reason && !memory && !confused.length) return { ok: false, code: 'E-WRONG-AI-105', message: 'AI 未给出有效诊断' };
  return { ok: true, reason, memory, confused };
}

module.exports = { attach, explain };
