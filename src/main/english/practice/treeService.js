'use strict';
/**
 * 关系树服务（T-M3-03/08）：进程内 5 分钟缓存；候选按词族/标签/同词库收敛，不再因词库大就退化。
 * 不参与判分。
 *
 * 0.7.9 修复的空白问题：
 * 1) 旧实现在词库 > 1000 卡时降级为「同 tag 候选」，而 `tag = ''` 几乎匹配不到任何卡，
 *    于是绝大多数卡片点开记忆树都是空的 —— 现在改成按「同词库 + 同标签 + 词族前缀」三路取候选，
 *    与词库大小无关。
 * 2) 根卡片查询要求 `extraction_status = 'ready'`，而历史导入的卡大量是 review / 空值，
 *    直接被判成「卡片不存在」。现在只按 deleted_at 判。
 * 3) 三枝全空时给 AI 补充入口（enrich），补充结果落成「拓展词」卡片，标记后进同一词库。
 */

const crypto = require('crypto');
const { buildRelations } = require('./relation.js');
const { cleanText } = require('../phrase/clean.js');
const { normalizeVariant } = require('../phrase/variants.js');
const { pickHeadword } = require('./morphemes.js');
const { relateWords, longestCommonPrefix } = require('./wordFamily.js');
const { TREE_CACHE_TTL_MS } = require('../phrase/constants.js');

const ctx = { getDb: null, aiStatus: null, aiComplete: null };
const cache = new Map();

const CANDIDATE_COLUMNS = `id, deck_id, focus_en, tag, answer_en, accepted_answers, recommendations_json,
  hint_zh, state, focus_blocks, is_extension, ext_kind, ext_parent_key`;

const DECK_LIMIT = 300;
const TAG_LIMIT = 200;
const FAMILY_LIMIT = 200;
const EXT_LIMIT = 40;

// 同根词最多补 4 个、易混词最多补 3 个：同根词如果参考「所有英文」会无限膨胀，
// 收词上限是刻意的（详见 CHANGELOG 说明）
const ENRICH_KIN_MAX = 4;
const ENRICH_CONFUSABLE_MAX = 3;
const AI_TIMEOUT_MS = 20000;

const ENRICH_PROMPT = `你是英语词汇拓展助手。给定一个词条（单词或词组）与中文释义，补两类内容。
1. sameRoot：与原词同一个词族的单词（词根相同、词性或派生不同），例如 sustain → sustainable / sustained / sustainability。
2. confusable：与原词拼写接近、或学习者最容易用混的单词（可以不同词族），例如 adopt → adapt。
只输出 JSON，不要解释、不要代码块：{"sameRoot":[{"en":"单词","zh":"中文"}],"confusable":[{"en":"单词或固定搭配","zh":"中文"}]}
要求：en 必须是单个单词或固定搭配，不是例句；zh 不超过 20 字；不得输出原词本身；不得输出原词的同义替换（那属于「可替换表达」）；不确定就少给。`;

function attach(options = {}) {
  for (const key of Object.keys(ctx)) {
    if (options[key] !== undefined && options[key] !== null) ctx[key] = options[key];
  }
}

function db() {
  if (!ctx.getDb) throw new Error('关系树服务尚未初始化');
  return ctx.getDb();
}

function focusKeyOf(text) {
  return normalizeVariant(text).slice(0, 120);
}

function mapCard(row) {
  return {
    cardId: row.id,
    deckId: row.deck_id,
    focusEn: row.focus_en || '',
    tag: row.tag || '',
    acceptedAnswers: (() => {
      try {
        const parsed = JSON.parse(row.accepted_answers || '[]');
        return Array.isArray(parsed) ? parsed : [];
      } catch { return []; }
    })(),
    recommendations: (() => {
      try {
        const parsed = JSON.parse(row.recommendations_json || '[]');
        return Array.isArray(parsed) ? parsed : [];
      } catch { return []; }
    })(),
    exampleEn: cleanText(row.answer_en),
    hintZh: cleanText(row.hint_zh),
    state: Number(row.state) || 0,
    blocks: row.focus_blocks || '[]',
    isExtension: Number(row.is_extension) || 0,
    extKind: row.ext_kind || '',
    extParentKey: row.ext_parent_key || '',
  };
}

function cardRow(cardId) {
  return db().prepare(`
    SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
    WHERE id = ? AND deleted_at IS NULL
  `).get(String(cardId || ''));
}

/**
 * 候选卡片：同词库 / 同标签 / 词族前缀 / 该卡的拓展词。
 * 每一路都有上限，总候选固定在一个数量级，词库再大也不会把整库拉进来。
 */
function loadCandidates(root) {
  const headword = pickHeadword(root.focusEn || '');
  const prefix = headword.slice(0, 4);
  const seen = new Map();
  let truncated = false;

  const push = (rows, limit) => {
    if (Array.isArray(rows) && rows.length >= limit) truncated = true;
    for (const row of rows || []) {
      if (!row || !row.id || seen.has(row.id)) continue;
      seen.set(row.id, mapCard(row));
    }
  };

  const base = "id <> ? AND deleted_at IS NULL AND COALESCE(focus_en, '') <> ''";

  if (root.deckId) {
    push(db().prepare(`
      SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
      WHERE ${base} AND deck_id = ?
      ORDER BY state DESC, id LIMIT ?
    `).all(root.cardId, root.deckId, DECK_LIMIT), DECK_LIMIT);
  }

  if (root.tag) {
    push(db().prepare(`
      SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
      WHERE ${base} AND tag = ?
      ORDER BY state DESC, id LIMIT ?
    `).all(root.cardId, root.tag, TAG_LIMIT), TAG_LIMIT);
  }

  if (prefix.length >= 3) {
    push(db().prepare(`
      SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
      WHERE ${base} AND lower(focus_en) LIKE ?
      ORDER BY state DESC, id LIMIT ?
    `).all(root.cardId, `${prefix.toLowerCase()}%`, FAMILY_LIMIT), FAMILY_LIMIT);
  }

  const parentKey = focusKeyOf(root.focusEn);
  if (parentKey) {
    push(db().prepare(`
      SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
      WHERE id <> ? AND deleted_at IS NULL AND COALESCE(is_extension, 0) = 1 AND ext_parent_key = ?
      ORDER BY id LIMIT ?
    `).all(root.cardId, parentKey, EXT_LIMIT), EXT_LIMIT);
  }

  return { cards: [...seen.values()], truncated };
}

function getRelations({ cardId } = {}) {
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-TREE-001' };

  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < TREE_CACHE_TTL_MS) {
    return { ok: true, cached: true, tree: cached.tree, degraded: cached.degraded };
  }

  const row = cardRow(id);
  if (!row || !row.focus_en) return { ok: false, code: 'E-TREE-001' };

  const root = mapCard(row);
  const { cards, truncated } = loadCandidates(root);
  const tree = buildRelations({ root, cards });
  cache.set(id, { at: Date.now(), tree, degraded: truncated });
  return { ok: true, tree, degraded: truncated };
}

function clearCache() {
  cache.clear();
}

function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  }
  return null;
}

function safeWord(value, max = 60) {
  return String(value == null ? '' : value)
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * 校验 AI 给的拓展词：用本地词族判定当裁判，AI 自相矛盾就丢掉。
 * 同根词被判成形近易混、易混词被判成同族，都说明这条不靠谱。
 */
function validateEnrich(raw, root) {
  const headword = pickHeadword(root.focusEn || '');
  const focusKey = focusKeyOf(root.focusEn);
  const existing = new Set();
  try {
    const rows = db().prepare('SELECT focus_en FROM translation_cards WHERE deleted_at IS NULL').all();
    for (const row of rows) existing.add(focusKeyOf(row.focus_en));
  } catch { /* 查不到就不去重 */ }

  const build = (list, kind, max) => {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const en = safeWord(typeof item === 'string' ? item : item?.en);
      const zh = safeWord(typeof item === 'string' ? '' : item?.zh, 40);
      if (!en || !/[A-Za-z]/.test(en)) continue;
      if (en.split(/\s+/).length > 4) continue;
      const key = focusKeyOf(en);
      if (!key || key === focusKey || seen.has(key) || existing.has(key)) continue;
      const relation = relateWords(headword, en);
      if (kind === 'kin') {
        // 同根词是「拼写/构词」关系，AI 说同族但本地判不出来时，至少要共享 3 个字母的词头；
        // 否则 maintain 这种近义词会被当成 sustain 的同根词，正是「同根词乱写」的老问题
        if (relation === 'confusable') continue;
        if (relation !== 'kin' && longestCommonPrefix(headword, en) < 3) continue;
      }
      if (kind === 'confusable' && relation === 'kin') continue;
      seen.add(key);
      out.push({ en, zh });
      if (out.length >= max) break;
    }
    return out;
  };

  return {
    sameRoot: build(raw?.sameRoot || raw?.kin || raw?.same_root, 'kin', ENRICH_KIN_MAX),
    confusable: build(raw?.confusable || raw?.confusables, 'confusable', ENRICH_CONFUSABLE_MAX),
  };
}

function makeId() {
  return `ext_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * 把拓展词写进同一词库。
 * - is_extension = 1：默认不进复习队列，只在词库/记忆树里出现
 * - ext_parent_key：挂在哪个词条下，记忆树据此归位
 * - origin = 'ai_ext'：便于在词库里筛出来批量清理
 */
function insertExtensions(root, items, kind) {
  if (!items.length) return 0;
  const target = db();
  const now = new Date().toISOString();
  const focusKey = focusKeyOf(root.focusEn);
  const stmt = target.prepare(`
    INSERT OR IGNORE INTO translation_cards
      (id, deck_id, subject, source_no, prompt_zh, answer_en, tag, state, due_at,
       created_at, updated_at, primary_category, categories, origin,
       focus_en, focus_key, hint_zh, hint_note, focus_type, card_kind, lemma, sense_key,
       extraction_status, legacy, is_extension, ext_kind, ext_parent_key, ext_source)
    VALUES
      (?, ?, ?, NULL, ?, ?, ?, 0, ?,
       ?, ?, ?, ?, 'ai_ext',
       ?, ?, ?, ?, 'word', 'word', ?, 'default',
       'ready', 0, 1, ?, ?, 'ai')
  `);
  let inserted = 0;
  target.transaction(() => {
    for (const item of items) {
      const zh = item.zh || '';
      const result = stmt.run(
        makeId(), root.deckId || '', '英语', zh || item.en, item.en, root.tag || '', now,
        now, now, 'new', JSON.stringify(['new']),
        item.en, focusKey, zh, zh ? '' : '待补充释义',
        item.en.toLowerCase(), kind, focusKey,
      );
      if (result && result.changes) inserted += 1;
    }
  })();
  return inserted;
}

/**
 * AI 补充同根词 / 易混词。
 * @returns {{ok:boolean, inserted?:number, kin?:number, confusable?:number, reason?:string, tree?:object}}
 */
async function enrich({ cardId, force = false } = {}) {
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-TREE-001' };

  const row = cardRow(id);
  if (!row || !row.focus_en) return { ok: false, code: 'E-TREE-001' };
  const root = mapCard(row);

  const status = (() => {
    try { return ctx.aiStatus?.() || { available: false }; } catch { return { available: false }; }
  })();
  if (!status.available) return { ok: true, inserted: 0, reason: 'no_key' };

  if (!force) {
    // 已经有拓展词的卡不重复生成，避免同一次点击把词库灌满
    const count = Number(db().prepare(`
      SELECT COUNT(*) AS n FROM translation_cards
      WHERE COALESCE(is_extension, 0) = 1 AND ext_parent_key = ? AND deleted_at IS NULL
    `).get(focusKeyOf(root.focusEn))?.n) || 0;
    if (count > 0) {
      clearCache();
      const fresh = getRelations({ cardId: id });
      return { ok: true, inserted: 0, reused: true, tree: fresh.tree };
    }
  }

  let content = '';
  try {
    const controller = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(AI_TIMEOUT_MS)
      : null;
    content = String(await ctx.aiComplete?.({
      system: ENRICH_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify({ focus: root.focusEn, hintZh: root.hintZh, tag: root.tag }) }],
      maxTokens: 500,
      signal: controller || undefined,
    }) || '');
  } catch (error) {
    return { ok: true, inserted: 0, reason: error?.name === 'TimeoutError' ? 'timeout' : 'ai_failed' };
  }

  const parsed = extractJson(content);
  if (!parsed) return { ok: true, inserted: 0, reason: 'invalid' };

  const items = validateEnrich(parsed, root);
  if (!items.sameRoot.length && !items.confusable.length) {
    return { ok: true, inserted: 0, reason: 'empty' };
  }

  const kin = insertExtensions(root, items.sameRoot, 'kin');
  const confusable = insertExtensions(root, items.confusable, 'confusable');
  clearCache();
  const fresh = getRelations({ cardId: id });
  return { ok: true, inserted: kin + confusable, kin, confusable, tree: fresh.tree };
}

/** 把拓展词转成正式卡片（进入复习队列） */
function promoteExtension({ cardId } = {}) {
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-CARD-NOT-FOUND' };
  const row = db().prepare('SELECT id FROM translation_cards WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!row) return { ok: false, code: 'E-CARD-NOT-FOUND' };
  db().prepare('UPDATE translation_cards SET is_extension = 0, origin = ?, updated_at = ? WHERE id = ?')
    .run('user', new Date().toISOString(), id);
  clearCache();
  return { ok: true, cardId: id };
}

module.exports = { attach, getRelations, clearCache, enrich, promoteExtension };
