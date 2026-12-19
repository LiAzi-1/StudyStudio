'use strict';
/**
 * W8-M3 - 词库 AI 批处理（只读分析，不写库）。
 * 对一批选中的词条给出「分类建议 + 释义补全建议 + 理由」，前端预览、逐项确认后再走现有写通道落库。
 * 因此这里绝不修改数据库：AI 只产出建议，落库由渲染层调用 setCategory / updateCard 完成，可回滚。
 *
 * ctx = { getSettings, aiStatus, aiComplete }，允许 requestId（取消）与 settings（换模型重试）。
 */
const ctx = { getSettings: null, aiStatus: null, aiComplete: null };

const ALLOWED_CATEGORIES = ['new', 'rare', 'writing', 'phrase'];
const MAX_CARDS = 30;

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

/** 批量分类/释义建议：返回 { ok, items:[{ id, category, hintZh, reason }] }。 */
async function analyze({ cards, requestId, settings } = {}) {
  const list = Array.isArray(cards) ? cards.filter((c) => c && c.id).slice(0, MAX_CARDS) : [];
  if (!list.length) return { ok: false, code: 'E-BATCH-AI-101', message: '请先选择要整理的卡片' };
  if (!aiReady()) return { ok: false, code: 'E-BATCH-AI-100', message: '未配置 AI，无法批量整理' };

  const ids = new Set(list.map((c) => String(c.id)));
  const payload = list.map((c) => ({
    id: String(c.id),
    词: String(c.focus || c.focus_en || '').slice(0, 60),
    现有释义: String(c.hintZh || c.hint_zh || c.prompt_zh || '').slice(0, 160),
    例句: String(c.example || c.answer_en || '').slice(0, 200),
    现有标签: String(c.tag || '').slice(0, 40),
    现有分类: String(c.category || c.primary_category || '').slice(0, 20),
  }));

  const system = '你是英语词库整理助手。对每个词条判断它更合适的分类，并（仅在现有释义为空或明显不准确时）给一句更准确的中文释义。'
    + '分类只能是以下之一：new(生词)、rare(熟词僻义)、writing(写作词汇)、phrase(词组/固定搭配)。'
    + '严格只输出一个 JSON 对象：第一个非空白字符必须是 {，最后一个字符必须是 }；禁止输出解释或 Markdown。'
    + '结构：{"items":[{"id":"卡片id","category":"new|rare|writing|phrase","hintZh":"更准确的中文释义，若无需修改则空字符串","reason":"一句话理由"}]}。'
    + '必须为输入里的每个 id 各返回一条，id 原样返回。';
  const user = JSON.stringify({ 词条: payload });

  const requestOnce = async () => {
    try {
      const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(45000) : undefined;
      const result = await ctx.aiComplete({
        system, messages: [{ role: 'user', content: user }], maxTokens: 2600, fast: true, signal, requestId, settings,
      });
      if (result && result.success === false) return { ok: false, code: 'E-BATCH-AI-102', message: result.error || 'AI 整理失败' };
      return { ok: true, content: String((result && result.content) || '') };
    } catch (error) {
      if (error && (error.name === 'AbortError' || /abort/i.test(String(error.message || '')))) {
        return { ok: false, code: 'E-BATCH-AI-109', message: '已取消' };
      }
      return { ok: false, code: 'E-BATCH-AI-103', message: error?.message || 'AI 整理失败' };
    }
  };

  let parsed = null;
  let lastError = null;
  for (let attempt = 0; attempt < 2 && !parsed; attempt += 1) {
    const res = await requestOnce();
    if (!res.ok) { lastError = res; if (res.code === 'E-BATCH-AI-109') break; continue; }
    parsed = extractJson(res.content);
  }
  if (!parsed) return lastError || { ok: false, code: 'E-BATCH-AI-104', message: 'AI 未返回可解析的整理结果' };

  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const items = [];
  const seen = new Set();
  for (const raw of rawItems) {
    const id = String((raw && raw.id) || '').trim();
    if (!id || !ids.has(id) || seen.has(id)) continue;
    const category = String((raw && raw.category) || '').trim().toLowerCase();
    if (!ALLOWED_CATEGORIES.includes(category)) continue;
    seen.add(id);
    items.push({
      id,
      category,
      hintZh: String((raw && raw.hintZh) || '').trim().slice(0, 200),
      reason: String((raw && raw.reason) || '').trim().slice(0, 160),
    });
  }
  if (!items.length) return { ok: false, code: 'E-BATCH-AI-105', message: 'AI 没有给出可用的整理建议' };
  return { ok: true, items, scanned: list.length };
}

module.exports = { attach, analyze, ALLOWED_CATEGORIES, MAX_CARDS };
