'use strict';
/**
 * 长难句拆解服务（T-M3-05/06）：AI 优先、规则兜底，结果按 example_hash 缓存；只读。
 */

const crypto = require('crypto');
const { ruleParse } = require('./sentenceRule.js');
const { SB_PROMPT_VERSION, SENTENCE_MAX_CHARS } = require('../phrase/constants.js');

const ctx = { getDb: null, getPracticeCard: null, aiStatus: null, aiComplete: null };

const SYSTEM_PROMPT = `你是英语长难句拆解助手。只输出 JSON 对象，不要解释、不要代码块：
{"en":"原句","main":[{"t":"原句里的片段","r":"主语|谓语|宾语|表语"}],"parts":[{"t":"原句里的片段","r":"定语从句|状语从句|介词短语|分词短语|插入语","of":"修饰哪个片段","note":"简短说明"}],"points":["怎么拆的中文提示"],"zh":"整句中文翻译"}
要求：en 与原文完全一致；main 按句中先后给出主干成分；parts 只收从句与修饰成分；t 必须是 en 的连续子串；无法判断时 parts 返回空数组。`;

function attach(options = {}) {
  for (const key of Object.keys(ctx)) {
    if (options[key] !== undefined && options[key] !== null) ctx[key] = options[key];
  }
}

function db() {
  if (!ctx.getDb) throw new Error('拆解服务尚未初始化');
  return ctx.getDb();
}

function hash(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 32);
}

function extractJson(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* 继续 */ }
  }
  return null;
}

function validate(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  const en = String(parsed.en || '').trim();
  const main = (Array.isArray(parsed.main) ? parsed.main : [])
    .slice(0, 6)
    .map((item) => ({ t: String(item?.t || '').slice(0, 200), r: String(item?.r || '').slice(0, 20) }))
    .filter((item) => item.t && item.r);
  if (!main.length) return null;
  const parts = (Array.isArray(parsed.parts) ? parsed.parts : [])
    .slice(0, 8)
    .map((item) => ({
      t: String(item?.t || '').slice(0, 200),
      r: String(item?.r || '').slice(0, 20),
      of: String(item?.of || '').slice(0, 80) || undefined,
      note: String(item?.note || '').slice(0, 80) || undefined,
    }))
    .filter((item) => item.t && item.r);
  const points = (Array.isArray(parsed.points) ? parsed.points : [])
    .slice(0, 5)
    .map((item) => String(item || '').slice(0, 120))
    .filter(Boolean);
  return {
    en,
    main,
    parts,
    points,
    zh: String(parsed.zh || '').slice(0, 400),
    hint: String(parsed.hint || '').slice(0, 120),
  };
}

function readCache(cardId, exampleHash) {
  const row = db().prepare(`
    SELECT parse_json, model FROM sentence_parses
    WHERE card_id = ? AND example_hash = ? AND prompt_version = ?
  `).get(String(cardId || ''), exampleHash, SB_PROMPT_VERSION);
  if (!row) return null;
  try { return { parse: JSON.parse(row.parse_json), model: row.model || '' }; } catch { return null; }
}

function writeCache(cardId, exampleHash, parse, model) {
  db().prepare(`
    INSERT OR REPLACE INTO sentence_parses (card_id, example_hash, prompt_version, parse_json, model, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(String(cardId || ''), exampleHash, SB_PROMPT_VERSION, JSON.stringify(parse), String(model || 'rule'), new Date().toISOString());
}

async function breakdown({ cardId, example = '', force = false } = {}) {
  const card = ctx.getPracticeCard?.(cardId);
  const source = String(example || card?.exampleEn || '').trim();
  if (!source) return { ok: false, code: 'E-BREAK-001', message: '例句为空' };
  if (source.length > SENTENCE_MAX_CHARS) return { ok: false, code: 'E-BREAK-001', message: '例句过长' };

  const exampleHash = hash(source);
  if (!force) {
    const cached = readCache(cardId, exampleHash);
    if (cached) return { ok: true, mode: 'cache', parse: cached.parse };
  }

  const status = (() => { try { return ctx.aiStatus?.() || { available: false }; } catch { return { available: false }; } })();
  if (status.available && typeof ctx.aiComplete === 'function') {
    try {
      const content = await ctx.aiComplete({ system: SYSTEM_PROMPT, messages: [{ role: 'user', content: source }], maxTokens: 800 });
      const parse = validate(extractJson(content));
      if (parse) {
        parse.en = parse.en || source;
        parse.zh = parse.zh || String(card?.promptZh || '');
        writeCache(cardId, exampleHash, parse, 'ai');
        return { ok: true, mode: 'ai', parse };
      }
    } catch { /* 降级到规则 */ }
  }

  const rule = ruleParse(source, { zh: card?.promptZh || '' });
  if (!rule.ok) return rule;
  writeCache(cardId, exampleHash, rule.parse, 'rule');
  return { ok: true, mode: rule.mode, parse: rule.parse };
}

/**
 * 真题卷里选中的句子：直接走规则拆解，不需要卡片 id、不写缓存。
 * （AI 版本仍只在卡片上下文中使用，避免临时句子污染 sentence_parses。）
 */
function breakdownText({ text = '', zh = '' } = {}) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return { ok: false, code: 'E-BREAK-001', message: '句子为空' };
  if (source.length > SENTENCE_MAX_CHARS) return { ok: false, code: 'E-BREAK-001', message: '句子过长' };
  const rule = ruleParse(source, { zh: String(zh || '') });
  if (!rule.ok) return rule;
  return { ok: true, mode: 'rule', parse: rule.parse };
}

module.exports = { attach, breakdown, breakdownText, SYSTEM_PROMPT };