'use strict';
/**
 * P1 导入第二段：把纯文本交 AI 切分为词组卡候选，逐条过规则校验生成「草稿」。
 * 只产出草稿与校验报告，不写库；确认入库由上层在用户核对后完成。
 */
const crypto = require('crypto');
const { normalizeCard } = require('./cardNormalize.js');
const { segmentPattern } = require('./segment.js');
const { splitSlashFocus } = require('./splitSlash.js');

const ctx = { getDb: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}
function db() {
  if (!ctx.getDb) throw new Error('AI 导入服务尚未初始化');
  return ctx.getDb();
}
function nowIso() { return new Date().toISOString(); }
function makeId(prefix) { return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`; }

const SYSTEM = '你是英语教研员。把输入文本按“考点词组/短语”切分为卡片。每条包含：'
  + 'focus（完整句型模板，可含 X / +名词 等占位符）、'
  + 'blocks（可默写的固定词块数组，必须都能在 focus 中原样出现，拼接后等于 focus 去掉占位符）、'
  + 'accepted（同义表达数组，可为空）、hint（中文释义）、answer（英文例句）。'
  + '只输出 JSON 数组：[{"focus":"","blocks":[],"accepted":[],"hint":"","answer":""}]，不要输出任何其它文字。';

function extractJsonArray(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const arr = JSON.parse(raw.slice(start, end + 1));
      if (Array.isArray(arr)) return arr;
    } catch { /* 尝试对象包裹 */ }
  }
  const os = raw.indexOf('{');
  const oe = raw.lastIndexOf('}');
  if (os >= 0 && oe > os) {
    try {
      const obj = JSON.parse(raw.slice(os, oe + 1));
      if (Array.isArray(obj.cards)) return obj.cards;
      if (Array.isArray(obj.items)) return obj.items;
    } catch { /* 忽略 */ }
  }
  return [];
}

function buildDrafts(items) {
  const list = Array.isArray(items) ? items : [];
  const drafts = [];
  let index = 0;
  for (const item of list) {
    const focusRaw = (item && (item.focus || item.focusEn)) || '';
    const accepted = item && (item.accepted || item.acceptedAnswers);
    const hint = item && (item.hint || item.hintZh);
    const answer = item && (item.answer || item.answerEn);
    const variants = splitSlashFocus(focusRaw);
    const expanded = variants.length > 1
      ? variants.map((variant) => ({ focus: variant, blocks: segmentPattern(variant).blocks }))
      : [{ focus: focusRaw, blocks: item && item.blocks }];
    for (const entry of expanded) {
      const result = normalizeCard({ focus: entry.focus, blocks: entry.blocks, accepted, hint, answer });
      drafts.push({
        index: index++,
        raw: item,
        normalized: result.normalized,
        warnings: result.warnings,
        status: result.needsReview ? 'needsReview' : 'ready',
        splitFrom: variants.length > 1 ? focusRaw : undefined,
      });
    }
  }
  const ready = drafts.filter((draft) => draft.status === 'ready').length;
  return { drafts, summary: { total: drafts.length, ready, needsReview: drafts.length - ready } };
}

async function extractDrafts({ text = '', aiComplete, aiStatus, settings } = {}) {
  const content = String(text || '').trim();
  if (!content) return { ok: false, code: 'E-P1-001', message: '缺少文本' };
  let status = { available: false };
  try { status = (aiStatus ? aiStatus(settings) : null) || { available: false }; } catch { status = { available: false }; }
  if (!status.available || !aiComplete) {
    return { ok: false, code: 'E-P1-AI-001', message: '未配置 AI，无法自动抽取，请手动导入' };
  }
  let output = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined;
    const res = await aiComplete({ system: SYSTEM, messages: [{ role: 'user', content: content.slice(0, 12000) }], maxTokens: 2000, fast: false, signal });
    if (res && res.success === false) return { ok: false, code: 'E-P1-AI-002', message: res.error || 'AI 抽取失败' };
    output = String((res && res.content) || '');
  } catch (error) {
    return { ok: false, code: 'E-P1-AI-003', message: (error && error.message) || 'AI 抽取失败' };
  }
  const items = extractJsonArray(output);
  if (!items.length) return { ok: false, code: 'E-P1-AI-004', message: 'AI 未返回可用的卡片数组' };
  const built = buildDrafts(items);
  return { ok: true, ...built };
}

function ensureDeck(target, name) {
  const existing = target.prepare('SELECT id FROM translation_decks WHERE name = ? LIMIT 1').get(name);
  if (existing) return existing.id;
  const id = makeId('deck');
  target.prepare('INSERT INTO translation_decks (id, name, subject, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, '英语', nowIso(), nowIso());
  return id;
}

function cardKindOf(blocks, focus) {
  const words = Array.isArray(blocks) && blocks.length
    ? blocks.join(' ').split(/\s+/).filter(Boolean)
    : String(focus || '').split(/\s+/).filter(Boolean);
  return words.length > 1 ? 'phrase' : 'word';
}

function commitDrafts({ drafts = [], deckName = 'AI 导入', onlyReady = true } = {}) {
  const target = db();
  const deckId = ensureDeck(target, String(deckName || 'AI 导入'));
  const now = nowIso();
  const exists = target.prepare('SELECT id FROM translation_cards WHERE deck_id = ? AND focus_en = ? LIMIT 1');
  const insert = target.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, subject, prompt_zh, answer_en, focus_en, focus_blocks, accepted_answers,
       card_kind, primary_category, extraction_status, state, due_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', 0, ?, ?, ?)
  `);
  let inserted = 0;
  let skipped = 0;
  target.transaction(() => {
    for (const draft of Array.isArray(drafts) ? drafts : []) {
      if (onlyReady && draft.status !== 'ready') { skipped += 1; continue; }
      const normalized = draft.normalized || {};
      const focus = String(normalized.focus || '').trim();
      if (!focus) { skipped += 1; continue; }
      if (exists.get(deckId, focus)) { skipped += 1; continue; }
      const blocks = Array.isArray(normalized.blocks) ? normalized.blocks : [];
      const accepted = Array.isArray(normalized.accepted) ? normalized.accepted : [];
      insert.run(
        makeId('card'), deckId, '英语', normalized.hint || focus, normalized.answer || focus,
        focus, JSON.stringify(blocks), JSON.stringify(accepted),
        cardKindOf(blocks, focus), (draft.raw && draft.raw.primary_category) || 'new',
        now, now, now,
      );
      inserted += 1;
    }
  })();
  return { ok: true, deckId, deckName: String(deckName || 'AI 导入'), inserted, skipped };
}

module.exports = { SYSTEM, extractJsonArray, buildDrafts, extractDrafts, commitDrafts, attach };