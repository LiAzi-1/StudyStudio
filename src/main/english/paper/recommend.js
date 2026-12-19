'use strict';
/**
 * AI 推荐表达（P4-02）：仅 paper 卡手动触发；2~5 条待确认；确认/编辑/删除；
 * 7 天复用、单卡单日 3 次；无 Key/失败返回空列表，不造假数据。
 * 推荐表达不替代例句、不进 accepted_answers / 题干 / 判分。
 */
const crypto = require('crypto');
const { makeError } = require('../errors.js');
const { focusKey: makeFocusKey, stripAbsolutePath } = require('./normalize.js');
const { normalizeVariant } = require('../phrase/variants.js');
const { relateWords } = require('../practice/wordFamily.js');
const { pickHeadword } = require('../practice/morphemes.js');

const PER_CARD_DAY = 3;
const REUSE_DAYS = 7;
const AI_TIMEOUT_MS = 15000;

const SYSTEM_PROMPT = `你是英语写作表达助手。根据给定词条与中文释义，给出 2~5 条可替换的英文表达。
只输出 JSON：{"items":[{"en":"表达","zh":"中文说明"}]}
要求：en 必须是短语或句式，不是完整例句；不得重复原词条；zh 不超过 60 字；不要解释、不要代码块。
严禁输出同根词（同词根、不同词性的派生词），例如 sustain 不要给 sustainable / sustained / sustainability —— 那属于记忆树的「同根词」，不是可替换表达。`;

const ctx = { getDb: null, getSettings: null, aiStatus: null, aiComplete: null };

function attach(options = {}) {
  for (const key of Object.keys(ctx)) {
    if (options[key] !== undefined && options[key] !== null) ctx[key] = options[key];
  }
}

function db() {
  if (!ctx.getDb) throw new Error('推荐表达服务尚未初始化');
  return ctx.getDb();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function settingValue(key, fallback) {
  try {
    const row = db().prepare('SELECT value FROM english_settings WHERE key = ?').get(key);
    if (!row) return fallback;
    const numeric = Number(row.value);
    return Number.isFinite(numeric) ? numeric : fallback;
  } catch {
    return fallback;
  }
}

function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  }
  const arrayStart = raw.indexOf('[');
  const arrayEnd = raw.lastIndexOf(']');
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    try { return { items: JSON.parse(raw.slice(arrayStart, arrayEnd + 1)) }; } catch { return null; }
  }
  return null;
}

function safeText(value, max) {
  const text = String(value == null ? '' : value).replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f]/g, '').trim();
  return stripAbsolutePath(text).value.slice(0, max);
}

function validateItems(rawItems, card) {
  const focus = String(card.focus_en || '').trim();
  const focusKey = makeFocusKey(focus);
  const accepted = (() => {
    try { return JSON.parse(card.accepted_answers || '[]'); } catch { return []; }
  })();
  const answer = String(card.answer_en || '').trim();
  const seen = new Set();
  const result = [];
  for (const item of Array.isArray(rawItems) ? rawItems : []) {
    const en = safeText(item?.en, 80);
    const zh = safeText(item?.zh, 120);
    if (!en || !/[A-Za-z]/.test(en)) continue;
    if (en === focus) continue;
    if (answer && answer.includes(en)) continue;
    if (accepted.includes(en)) continue;
    // 同根词不是「可替换表达」：它们在记忆树的同根词分支里，
    // 混进推荐表达会让人以为 sustain 可以替换成 sustainable（词性都不一样）
    if (relateWords(pickHeadword(focus), en) === 'kin') continue;
    const variant = normalizeVariant(en);
    if (!variant || seen.has(variant)) continue;
    seen.add(variant);
    result.push({ en, zh });
    if (result.length >= 5) break;
  }
  return { items: result, focusKey };
}

/**
 * 历史数据里 AI 常把同根词写进推荐表达（sustain → sustainable）。
 * 读的时候按词族归位：同族的只计数、不展示，它们在记忆树的「同根词」分支里。
 */
function splitByFamily(focus, items) {
  const headword = pickHeadword(String(focus || ''));
  if (!headword) return { items, kinCount: 0 };
  const kept = [];
  let kinCount = 0;
  for (const item of items) {
    if (relateWords(headword, item.en) === 'kin') kinCount += 1;
    else kept.push(item);
  }
  return { items: kept, kinCount };
}

function listByFocus(focusKey, focusText = '') {
  const rows = db().prepare(`
    SELECT * FROM card_recommendations
    WHERE focus_key = ? AND is_deleted = 0 AND status <> 'rejected'
    ORDER BY CASE status WHEN 'confirmed' THEN 0 ELSE 1 END, created_at ASC
  `).all(focusKey).map((row) => ({
    id: row.id,
    en: row.en || row.content || '',
    zh: row.zh || '',
    status: row.status,
    source: row.source,
    confirmedAt: row.confirmed_at || '',
  }));
  const split = splitByFamily(focusText, rows);
  return { items: split.items, kinCount: split.kinCount };
}

function list({ focusKey: key = '', cardId = '' } = {}) {
  // 统一规范化：调用方可能传原始 focus_en（含大写/占位符），务必归一化后再查，
  // 否则与入库时用 makeFocusKey 生成的 focus_key 对不上，跨词库数据就接不上。
  let focusKey = makeFocusKey(String(key || ''));
  let focus = '';
  if (cardId) {
    const card = db().prepare('SELECT focus_en FROM translation_cards WHERE id = ?').get(String(cardId));
    focus = String(card?.focus_en || '');
  }
  if (!focusKey) focusKey = makeFocusKey(focus);
  if (!focusKey) return { ok: true, items: [], kinCount: 0, focusKey: '' };
  const { items, kinCount } = listByFocus(focusKey, focus || focusKey);
  return { ok: true, focusKey, items, kinCount };
}

function recentRun(focusKey) {
  const cutoff = new Date(Date.now() - REUSE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return db().prepare(`
    SELECT * FROM recommendation_runs
    WHERE focus_key = ? AND status = 'success' AND COALESCE(generated_at, created_at) >= ?
    ORDER BY COALESCE(generated_at, created_at) DESC LIMIT 1
  `).get(focusKey, cutoff);
}

function cardOf(cardId) {
  return db().prepare('SELECT * FROM translation_cards WHERE id = ? AND deleted_at IS NULL').get(String(cardId || ''));
}

async function generate({ cardId } = {}) {
  const target = db();
  const card = cardOf(cardId);
  if (!card) return { ok: false, code: 'E-PAPER-701', message: '卡片不存在' };
  const isPaper = card.source_type === 'paper' || card.origin === 'paper';
  if (!isPaper) return { ok: false, code: 'E-PAPER-801', message: '仅真题卷卡片支持推荐表达' };

  const focus = String(card.focus_en || card.pattern_en || '').trim();
  if (!focus) return { ok: false, code: 'E-PAPER-801', message: '卡片缺少目标词' };
  const focusKey = makeFocusKey(focus);
  const now = nowIso();

  const reusedRun = recentRun(focusKey);
  if (reusedRun) {
    return { ok: true, reused: true, ...listByFocus(focusKey, focus), reason: '' };
  }

  const daily = target.prepare(`
    SELECT COUNT(*) AS n FROM recommendation_runs
    WHERE card_id = ? AND substr(COALESCE(generated_at, created_at), 1, 10) = ?
  `).get(card.id, today()).n;
  const limit = Math.max(1, settingValue('paper_recommend_per_card_day', PER_CARD_DAY));
  if (daily >= limit) return { ok: false, code: 'E-PAPER-802' };

  const settings = (() => { try { return ctx.getSettings?.() || null; } catch { return null; } })();
  const status = (() => {
    try { return ctx.aiStatus?.(settings) || { available: false }; } catch { return { available: false }; }
  })();

  const runId = makeId('recrun');
  const traceStart = Date.now();
  if (!status.available) {
    target.prepare(`
      INSERT INTO recommendation_runs
        (id, card_id, focus_key, focus_en, status, generated_at, item_count, error_code, model, created_at)
      VALUES (?, ?, ?, ?, 'degraded', ?, 0, 'no_key', NULL, ?)
    `).run(runId, card.id, focusKey, focus, now, now);
    return { ok: true, reused: false, ...listByFocus(focusKey, focus), reason: 'no_key' };
  }

  let content = '';
  let failed = '';
  try {
    const controller = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(AI_TIMEOUT_MS)
      : null;
    const result = await ctx.aiComplete({
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify({ focus, hintZh: card.hint_zh || '', tag: card.tag || '' }) }],
      maxTokens: 500,
      signal: controller || undefined,
    });
    if (result && result.success === false) failed = result.error || 'ai_failed';
    content = String(result?.content || '');
  } catch (error) {
    failed = error?.name === 'TimeoutError' ? 'timeout' : (error?.message || 'ai_failed');
  }

  const parsed = failed ? null : extractJson(content);
  const validated = parsed ? validateItems(parsed.items || parsed.recommendations || parsed, card) : { items: [] };
  const duration = Date.now() - traceStart;
  try {
    target.prepare(`
      INSERT INTO ai_traces
        (purpose, model, prompt_version, input_tokens, output_tokens, duration_ms, status, error_code, created_at, input_hash, input_chars)
      VALUES ('paper_recommend', ?, 'sb-v1', 0, 0, ?, ?, ?, ?, ?, ?)
    `).run(
      settings?.model || null, duration, failed || !validated.items.length ? 'error' : 'ok',
      failed || (!validated.items.length ? 'invalid' : null), now,
      makeFocusKey(focus), focus.length,
    );
  } catch { /* 账本失败不阻断 */ }

  if (!validated.items.length) {
    const reason = failed ? (failed === 'timeout' ? 'timeout' : 'no_key') : 'invalid';
    target.prepare(`
      INSERT INTO recommendation_runs
        (id, card_id, focus_key, focus_en, status, generated_at, item_count, error_code, model, created_at)
      VALUES (?, ?, ?, ?, 'failed', ?, 0, ?, ?, ?)
    `).run(runId, card.id, focusKey, focus, now, reason, settings?.model || null, now);
    return { ok: true, reused: false, ...listByFocus(focusKey, focus), reason };
  }

  const insertItem = target.prepare(`
    INSERT INTO card_recommendations
      (id, card_id, focus_key, en, zh, content, status, source, ai_raw_json, run_id, created_at, updated_at, is_deleted)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', 'ai', ?, ?, ?, ?, 0)
  `);
  target.transaction(() => {
    target.prepare(`
      INSERT INTO recommendation_runs
        (id, card_id, focus_key, focus_en, status, generated_at, item_count, model, created_at)
      VALUES (?, ?, ?, ?, 'success', ?, ?, ?, ?)
    `).run(runId, card.id, focusKey, focus, now, validated.items.length, settings?.model || null, now);
    for (const item of validated.items) {
      insertItem.run(makeId('rec'), card.id, focusKey, item.en, item.zh, JSON.stringify(item), JSON.stringify(item), runId, now, now);
    }
  })();

  return { ok: true, reused: false, ...listByFocus(focusKey, focus), reason: '' };
}

function updateRow(id, { en, zh, status, confirmedAt } = {}) {
  const target = db();
  const row = target.prepare('SELECT * FROM card_recommendations WHERE id = ? AND is_deleted = 0').get(String(id || ''));
  if (!row) return null;
  const nextEn = en === undefined ? row.en : safeText(en, 80);
  const nextZh = zh === undefined ? row.zh : safeText(zh, 120);
  target.prepare(`
    UPDATE card_recommendations SET en = ?, zh = ?, status = ?, source = 'user',
      user_value_json = ?, confirmed_at = ?, updated_at = ? WHERE id = ?
  `).run(
    nextEn, nextZh, status || row.status, JSON.stringify({ en: nextEn, zh: nextZh }),
    confirmedAt ?? row.confirmed_at, nowIso(), row.id,
  );
  return { ...row, en: nextEn, zh: nextZh, status: status || row.status };
}

function confirm({ id } = {}) {
  const row = updateRow(id, { status: 'confirmed', confirmedAt: nowIso() });
  if (!row) return { ok: false, code: 'E-PAPER-701' };
  return { ok: true, item: { id: row.id, en: row.en, zh: row.zh, status: row.status, source: row.source } };
}

function edit({ id, en, zh } = {}) {
  const row = updateRow(id, { en, zh });
  if (!row) return { ok: false, code: 'E-PAPER-701' };
  return { ok: true, item: { id: row.id, en: row.en, zh: row.zh, status: row.status, source: row.source } };
}

function remove({ id } = {}) {
  const target = db();
  const row = target.prepare('SELECT * FROM card_recommendations WHERE id = ?').get(String(id || ''));
  if (!row) return { ok: false, code: 'E-PAPER-701' };
  target.prepare(`
    UPDATE card_recommendations SET is_deleted = 1, status = 'rejected', updated_at = ? WHERE id = ?
  `).run(nowIso(), row.id);
  return { ok: true, id: row.id };
}

function add({ cardId, focusKey: key = '', en, zh = '' } = {}) {
  const card = cardOf(cardId);
  if (!card) return { ok: false, code: 'E-PAPER-701' };
  const focusKey = String(key || makeFocusKey(card.focus_en || ''));
  const text = safeText(en, 80);
  if (!text) return { ok: false, code: 'E-PAPER-801', message: '表达不能为空' };
  const now = nowIso();
  const id = makeId('rec');
  db().prepare(`
    INSERT INTO card_recommendations
      (id, card_id, focus_key, en, zh, content, status, source, user_value_json, created_at, updated_at, is_deleted)
    VALUES (?, ?, ?, ?, ?, ?, 'confirmed', 'user', ?, ?, ?, 0)
  `).run(id, card.id, focusKey, text, safeText(zh, 120), JSON.stringify({ en: text, zh: safeText(zh, 120) }), JSON.stringify({ en: text, zh: safeText(zh, 120) }), now, now);
  return { ok: true, item: { id, en: text, zh: safeText(zh, 120), status: 'confirmed', source: 'user' } };
}

module.exports = {
  generate,
  list,
  confirm,
  edit,
  remove,
  add,
  attach,
};