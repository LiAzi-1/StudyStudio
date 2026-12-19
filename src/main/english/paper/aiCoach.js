'use strict';
/**
 * W7 - 阅读练习的 AI 讲评能力（只读，不写任何业务表）：
 *  - explainMistake  ④ 错因讲解（填空/小测答错后）
 *  - compareExample  ⑤ 例句对比（学生的版本 vs 正确版本）
 *  - distractors     ⑥ 选择题干扰项生成（匹配题的「换一批干扰项」）
 *
 * 统一 ctx = { getDb, getSettings, aiStatus, aiComplete }，与 examples.js 一致。
 * 每次调用都允许前端传入 requestId（取消）与 settings（换模型重试）。
 */
const ctx = { getDb: null, getSettings: null, aiStatus: null, aiComplete: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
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

async function callJson({ system, user, maxTokens, timeout, requestId, settings, failCode, failLabel }) {
  let content = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined;
    const result = await ctx.aiComplete({
      system, messages: [{ role: 'user', content: user }], maxTokens, fast: true, signal, requestId, settings,
    });
    if (result && result.success === false) return { ok: false, code: `${failCode}-2`, message: result.error || `${failLabel}失败` };
    content = String((result && result.content) || '');
  } catch (error) {
    if (error && (error.name === 'AbortError' || /abort/i.test(String(error.message || '')))) {
      return { ok: false, code: `${failCode}-9`, message: '已取消' };
    }
    return { ok: false, code: `${failCode}-3`, message: (error && error.message) || `${failLabel}失败` };
  }
  const parsed = extractJson(content);
  if (!parsed) return { ok: false, code: `${failCode}-4`, message: `AI 未给出可用结果` };
  return { ok: true, data: parsed };
}

/** ④ 错因讲解：返回 { reason, tips[] }。 */
async function explainMistake({ focus, expected, userAnswer, missing, extra, sentence, requestId, settings } = {}) {
  const word = String(focus || expected || '').trim();
  if (!word) return { ok: false, code: 'E-PAPER-AI-101', message: '缺少目标词' };
  if (!aiReady()) return { ok: false, code: 'E-PAPER-AI-100', message: '未配置 AI，无法讲评' };
  const system = '你是耐心的英语老师。学生在句子填空题答错了，请用中文简明讲解错因（词义、搭配、语法或拼写），'
    + '并给出 1-3 条可执行的改正/记忆建议。只输出 JSON：{"reason":"错因讲解","tips":["建议1","建议2"]}，不要输出其它文字。';
  const user = JSON.stringify({
    target: word,
    correct: String(expected || ''),
    student: String(userAnswer || ''),
    missing: Array.isArray(missing) ? missing : [],
    extra: Array.isArray(extra) ? extra : [],
    sentence: String(sentence || '').slice(0, 300),
  });
  const res = await callJson({ system, user, maxTokens: 600, timeout: 25000, requestId, settings, failCode: 'E-PAPER-AI-10', failLabel: '讲解' });
  if (!res.ok) return res;
  const reason = String(res.data.reason || '').trim();
  const tips = Array.isArray(res.data.tips) ? res.data.tips.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 4) : [];
  if (!reason && !tips.length) return { ok: false, code: 'E-PAPER-AI-104', message: 'AI 未给出有效讲解' };
  return { ok: true, reason, tips };
}

/** ⑤ 例句对比：返回 { yourVersion, corrected, note }。 */
async function compareExample({ focus, expected, userAnswer, example, sentence, requestId, settings } = {}) {
  const word = String(focus || expected || '').trim();
  if (!word) return { ok: false, code: 'E-PAPER-AI-111', message: '缺少目标词' };
  if (!aiReady()) return { ok: false, code: 'E-PAPER-AI-110', message: '未配置 AI，无法对比' };
  const system = '你是英语老师。学生把例句中的词填错了。请把「学生版本」和「正确版本」两句英文并排给出，'
    + '并用一句中文点明关键差异（词义/搭配/语法）。只输出 JSON：{"yourVersion":"学生版本英文句子","corrected":"正确版本英文句子","note":"一句中文点评"}，不要输出其它文字。';
  const user = JSON.stringify({
    target: word,
    correct: String(expected || ''),
    student: String(userAnswer || ''),
    example: String(example || sentence || '').slice(0, 300),
  });
  const res = await callJson({ system, user, maxTokens: 600, timeout: 25000, requestId, settings, failCode: 'E-PAPER-AI-11', failLabel: '对比' });
  if (!res.ok) return res;
  const yourVersion = String(res.data.yourVersion || '').trim();
  const corrected = String(res.data.corrected || '').trim();
  const note = String(res.data.note || '').trim();
  if (!corrected && !note) return { ok: false, code: 'E-PAPER-AI-114', message: 'AI 未给出有效对比' };
  return { ok: true, yourVersion, corrected, note };
}

/** ⑥ 干扰项生成：返回 3 个似是而非的错误选项（与正确答案同语言）。 */
async function distractors({ word, zh, direction, requestId, settings } = {}) {
  const wordText = String(word || '').trim();
  const zhText = String(zh || '').trim();
  if (!wordText && !zhText) return { ok: false, code: 'E-PAPER-AI-121', message: '缺少词条' };
  if (!aiReady()) return { ok: false, code: 'E-PAPER-AI-120', message: '未配置 AI，保留原有选项' };
  const lang = direction === 'zh2en' ? '英文单词' : '中文释义';
  const correct = direction === 'zh2en' ? wordText : zhText;
  const system = `你是英语出题老师。请围绕给定单词，生成 3 个「${lang}」形式的干扰项：必须似是而非（形近/义近/同根/易混），`
    + `且都与正确答案不同、彼此不重复、长度接近。只输出 JSON：{"options":["选项1","选项2","选项3"]}，不要输出其它文字。`;
  const user = JSON.stringify({ word: wordText, meaning: zhText, direction: direction || 'en2zh', correct });
  const res = await callJson({ system, user, maxTokens: 400, timeout: 20000, requestId, settings, failCode: 'E-PAPER-AI-12', failLabel: '生成干扰项' });
  if (!res.ok) return res;
  const raw = Array.isArray(res.data.options) ? res.data.options : [];
  const seen = new Set([String(correct || '').trim().toLowerCase()]);
  const options = [];
  for (const item of raw) {
    const value = String(item || '').trim();
    const key = value.toLowerCase();
    if (!value || value.length > 60 || seen.has(key)) continue;
    seen.add(key);
    options.push(value);
    if (options.length >= 3) break;
  }
  if (options.length < 2) return { ok: false, code: 'E-PAPER-AI-124', message: 'AI 未给出足够干扰项' };
  return { ok: true, options };
}

module.exports = { attach, explainMistake, compareExample, distractors };
