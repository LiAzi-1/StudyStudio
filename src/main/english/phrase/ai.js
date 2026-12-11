'use strict';
/**
 * AI 增强（P-12~P-15）：只做补全/纠错，不判分；未配置 AI 时返回明确降级码。
 */

const aiService = require('../../ai/index.js');
const { cleanText } = require('./clean.js');
const { isSentenceLike, isExampleLeak, splitAlternatives } = require('./variants.js');
const { segmentPattern, isStructureOnlyPlaceholder } = require('./segment.js');
const { PROMPT_VERSION } = require('./constants.js');

const AI_BATCH_SIZE = 20;
const MAX_ACCEPTED = 6;

const SYSTEM_PROMPT = `你是英语翻译考点的词组整理助手。输入是一批中文翻译考点（JSON 数组）。
对每一条输出一个对象：
- id：原样返回输入的 no
- focus：从 pattern 提取“可默写的英文考点词组/句型”，保留占位符（如 + 名词、...、X）
- accepted：从 alternatives 拆出的可接受短语变体（最多 6 个，每个必须是短语，不能是完整句子）
- hint：中文触发词（可精简）
- pitfall：避坑提醒（可精简）
- confidence：0~1
- reason：一句话说明
硬约束：
1. 绝对不要把 answer（英文例句）写进 focus 或 accepted；例句只作附加内容，不参与默写。
2. 无法得到可默写词组时，focus 返回空字符串。
3. 只输出 JSON 数组，不要解释、不要 Markdown 代码块。`;

function hasApiKey(settings) {
  if (!settings || typeof settings !== 'object') return false;
  const stack = [settings];
  const seen = new Set();
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    for (const [key, value] of Object.entries(current)) {
      if (/api[_-]?key/i.test(key) && typeof value === 'string' && value.trim()) return true;
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return false;
}

function aiStatus(settings) {
  if (!settings) return { available: false, code: 'E-AI-000', message: '尚未配置 AI' };
  if (!hasApiKey(settings)) return { available: false, code: 'E-AI-001', message: 'AI 配置缺少密钥' };
  return { available: true, code: '', message: 'AI 可用' };
}

function extractArray(text) {
  const raw = String(text || '');
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch { /* 继续尝试宽松解析 */ }
  }
  try {
    const parsed = aiService.parseAIJson(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
  } catch { /* 忽略 */ }
  return [];
}

function buildPayload(rows) {
  return rows.map((row) => ({
    no: row.no,
    tag: row.tag,
    trigger: row.trigger,
    pattern: row.pattern,
    alternatives: row.alternatives,
    answer: row.answer,
    prompt: row.prompt,
    pitfall: row.pitfall,
  }));
}

/**
 * 校验并裁剪 AI 输出；example_leak / 整句变体一律丢弃。
 */
function validateCandidate(raw, sourceRow = {}) {
  const id = raw?.id ?? raw?.no ?? sourceRow.no ?? null;
  const marks = [];
  const focus = cleanText(raw?.focus || '').slice(0, 140);
  if (!focus) return { ok: false, reason: 'E-AI-101', id, marks: ['empty_focus'] };
  if (isStructureOnlyPlaceholder(focus)) return { ok: false, reason: 'E-AI-102', id, marks: ['placeholder_only'] };
  if (isExampleLeak(focus, sourceRow.answer || '')) {
    return { ok: false, reason: 'E-AI-103', id, marks: ['example_leak'] };
  }
  const segment = segmentPattern(focus);
  if (!segment.blocks.length) return { ok: false, reason: 'E-AI-104', id, marks: ['no_blocks'] };

  const accepted = [];
  const seen = new Set();
  for (const item of Array.isArray(raw?.accepted) ? raw.accepted : splitAlternatives(sourceRow.alternatives || '', { example: sourceRow.answer || '' }).accepted) {
    const text = cleanText(item).slice(0, 80);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isSentenceLike(text)) { marks.push('accepted_sentence_dropped'); continue; }
    if (isExampleLeak(text, sourceRow.answer || '')) { marks.push('accepted_example_leak'); continue; }
    accepted.push(text);
    if (accepted.length >= MAX_ACCEPTED) break;
  }

  const confidence = Math.min(1, Math.max(0, Number(raw?.confidence) || 0.5));
  return {
    ok: true,
    id,
    focus,
    focus_blocks: segment.blocks,
    accepted,
    hint: cleanText(raw?.hint || sourceRow.trigger || '').slice(0, 120),
    pitfall: cleanText(raw?.pitfall || sourceRow.pitfall || '').slice(0, 300),
    confidence,
    reason: cleanText(raw?.reason || '').slice(0, 200),
    marks,
  };
}

/**
 * 分批调用 AI；单批/单条失败隔离，不中断整批。
 * @returns {{ok:boolean, code:string, items:Array, errors:Array, promptVersion:string}}
 */
async function enrichBatch(rows, { settings, signal } = {}) {
  const status = aiStatus(settings);
  if (!status.available) {
    return { ok: false, code: status.code, message: status.message, items: [], errors: [] };
  }
  const source = (Array.isArray(rows) ? rows : []).filter((row) => row && String(row.pattern || '').trim());
  if (!source.length) return { ok: true, code: '', items: [], errors: [] };

  const items = [];
  const errors = [];
  for (let offset = 0; offset < source.length; offset += AI_BATCH_SIZE) {
    const batch = source.slice(offset, offset + AI_BATCH_SIZE);
    try {
      const result = await aiService.complete(settings, {
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: JSON.stringify(buildPayload(batch)) }],
        maxTokens: 3000,
        fast: true,
        signal,
      });
      if (!result?.success) {
        errors.push({ batch: offset, code: 'E-AI-201', message: result?.error || '模型调用失败' });
        continue;
      }
      const parsed = extractArray(result.content);
      if (!parsed.length) {
        errors.push({ batch: offset, code: 'E-AI-202', message: '模型输出无法解析' });
        continue;
      }
      const byNo = new Map(batch.map((row) => [String(row.no), row]));
      for (const raw of parsed) {
        const sourceRow = byNo.get(String(raw?.id ?? raw?.no)) || batch[0];
        const checked = validateCandidate(raw, sourceRow);
        if (checked.ok) items.push({ ...checked, source_row: sourceRow.no, source: sourceRow });
        else errors.push({ batch: offset, id: checked.id, code: checked.reason, marks: checked.marks });
      }
    } catch (error) {
      errors.push({ batch: offset, code: 'E-AI-203', message: error?.message || 'AI 调用异常' });
    }
  }
  return { ok: true, code: '', items, errors, promptVersion: PROMPT_VERSION };
}

module.exports = {
  AI_BATCH_SIZE,
  SYSTEM_PROMPT,
  hasApiKey,
  aiStatus,
  validateCandidate,
  enrichBatch,
};