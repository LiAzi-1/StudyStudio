'use strict';
/**
 * C 阶段：词条结构化 + 逐项溯源落库。
 *
 * 目标：把过去「记忆树里即时计算、不落库」的关联项，连同词条自身的义项 / 词性 / 例句 /
 * 来源 / 核验状态，落到 DB，做到逐项可溯源、可核验。音标暂时没有数据源，先留空占位。
 *
 * 设计约束（很重要）：
 * - 纯增量：只 CREATE TABLE IF NOT EXISTS / 存在性判断后 ADD COLUMN，绝不删列、不改旧数据。
 * - 幂等：重复同步不会产生重复行；也不覆盖人工标成 verified 的核验状态。
 * - 只做「结构化落库 + 读取」，不参与判分，不影响复习队列。
 */

const crypto = require('crypto');

// 核验状态口径（与前端星图节点 status 一一对应）：
// built    = 已入库（有独立卡片，来源可核）
// derived  = 规则推导，待核验（无独立卡片）
// pending  = AI 补充的拓展词，待建词条
// verified = 人工确认（同步时不回退）
const VERIFY = { built: 'built', derived: 'derived', pending: 'pending', verified: 'verified' };

const SOURCE_LABELS = {
  accepted: '词库·可替换',
  recommend: '词库·推荐',
  card: '词库',
  ai: 'AI 补充',
  ai_kin: 'AI 补充·同根',
  ai_confusable: 'AI 补充·易混',
  rule: '规则推导',
  import: '导入',
  paper: '试卷阅读',
  user: '人工',
  backfill: '回填',
  manual: '人工',
};

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function columnNames(db, table) {
  try {
    return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  } catch {
    return new Set();
  }
}

/** 幂等建表 / 加列。任何异常由调用方兜住，绝不阻挡记忆树。 */
function ensureEntrySchema(db) {
  if (!db || typeof db.exec !== 'function') return { ok: false };
  db.exec(`
    CREATE TABLE IF NOT EXISTS card_senses (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL,
      pos TEXT,
      sense_zh TEXT,
      sense_en TEXT,
      example_en TEXT,
      example_zh TEXT,
      phonetic TEXT,
      source TEXT NOT NULL DEFAULT 'import',
      source_ref TEXT,
      verify_status TEXT NOT NULL DEFAULT 'built',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS word_relations (
      id TEXT PRIMARY KEY,
      root_card_id TEXT NOT NULL,
      branch TEXT NOT NULL,
      text TEXT NOT NULL,
      gloss TEXT,
      pos TEXT,
      phonetic TEXT,
      example_en TEXT,
      child_card_id TEXT,
      source TEXT NOT NULL DEFAULT 'rule',
      source_ref TEXT,
      verify_status TEXT NOT NULL DEFAULT 'derived',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_card_senses_card ON card_senses(card_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_word_relations_root ON word_relations(root_card_id, branch);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_word_relations_key ON word_relations(root_card_id, branch, text);
  `);
  const cols = columnNames(db, 'translation_cards');
  if (cols.size && !cols.has('verify_status')) {
    db.exec("ALTER TABLE translation_cards ADD COLUMN verify_status TEXT NOT NULL DEFAULT 'built'");
  }
  return { ok: true };
}

function cardRowOf(db, cardId) {
  try {
    return db.prepare(`
      SELECT id, focus_en, hint_zh, pos, pron, answer_en, source_type, source_ref
      FROM translation_cards WHERE id = ? AND COALESCE(deleted_at, '') = ''
    `).get(String(cardId || ''));
  } catch {
    return null;
  }
}

/** 把整段中文释义按分号切成若干义项（最多 6 条）。 */
function splitSenses(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  return raw
    .split(/[；;]\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 6);
}

/**
 * 同步中心词的义项：仅在「该卡尚无义项」时按 hint_zh 派生写入。
 * 已有义项则保持不动（允许后续人工修订不被覆盖）。
 */
function syncRootSenses(db, cardId) {
  const card = cardRowOf(db, cardId);
  if (!card) return [];
  const existing = db.prepare('SELECT COUNT(*) AS n FROM card_senses WHERE card_id = ?').get(card.id)?.n || 0;
  if (!existing) {
    const parts = splitSenses(card.hint_zh);
    if (parts.length) {
      const now = nowIso();
      const source = String(card.source_type || 'import') || 'import';
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO card_senses
          (id, card_id, pos, sense_zh, sense_en, example_en, example_zh, phonetic,
           source, source_ref, verify_status, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, 'built', ?, ?, ?)
      `);
      db.transaction(() => {
        parts.forEach((sense, index) => {
          stmt.run(
            makeId('sense'), card.id, card.pos || null, sense,
            index === 0 ? (card.answer_en || null) : null,
            card.pron || null, source, card.source_ref || null, index, now, now,
          );
        });
      })();
    }
  }
  return loadSenses(db, card.id);
}

function loadSenses(db, cardId) {
  try {
    return db.prepare(`
      SELECT id, pos, sense_zh, sense_en, example_en, example_zh, phonetic,
             source, source_ref, verify_status, sort_order
      FROM card_senses WHERE card_id = ? ORDER BY sort_order ASC
    `).all(String(cardId || '')).map((row) => ({
      ...row,
      sourceLabel: SOURCE_LABELS[row.source] || row.source || '',
    }));
  } catch {
    return [];
  }
}

function verifyStatusOf(item) {
  if (item.verifyStatus) return item.verifyStatus;
  if (item.isExtension) return VERIFY.pending;
  if (item.cardId) return VERIFY.built;
  return VERIFY.derived;
}

function sourceOf(item) {
  if (item.source) return item.source;
  if (item.isExtension) return item.kind === 'confusable' ? 'ai_confusable' : 'ai_kin';
  if (item.cardId) return 'card';
  return 'rule';
}

/**
 * 把一棵记忆树的所有关联项 upsert 进 word_relations（逐项溯源）。
 * 冲突时保留人工标成 verified 的状态，其余用最新派生状态覆盖。
 */
function syncRelations(db, rootCardId, branches) {
  if (!rootCardId || !Array.isArray(branches)) return 0;
  const now = nowIso();
  const stmt = db.prepare(`
    INSERT INTO word_relations
      (id, root_card_id, branch, text, gloss, pos, phonetic, example_en,
       child_card_id, source, source_ref, verify_status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(root_card_id, branch, text) DO UPDATE SET
      gloss = excluded.gloss,
      pos = excluded.pos,
      phonetic = excluded.phonetic,
      example_en = excluded.example_en,
      child_card_id = excluded.child_card_id,
      source = excluded.source,
      source_ref = excluded.source_ref,
      verify_status = CASE WHEN word_relations.verify_status = 'verified' THEN 'verified' ELSE excluded.verify_status END,
      updated_at = excluded.updated_at
  `);
  let n = 0;
  db.transaction(() => {
    for (const branch of branches) {
      for (const item of branch.items || []) {
        const text = String(item.text || '').trim();
        if (!text) continue;
        // 只有「指向另一张真实卡片」才算子卡；可替换/推荐表达沿用根卡自身 id 的不记作子卡
        const childCardId = (item.cardId && String(item.cardId) !== String(rootCardId)) ? item.cardId : null;
        const result = stmt.run(
          makeId('wrel'), String(rootCardId), String(branch.type || ''), text,
          item.gloss || null, item.pos || null, item.phonetic || null, item.exampleEn || null,
          childCardId, sourceOf(item), item.source || null, verifyStatusOf(item), now, now,
        );
        if (result && result.changes) n += 1;
      }
    }
  })();
  return n;
}

/** 落库 + 回填义项，供 treeService 在返回前调用。 */
function syncTree(db, { rootCardId, branches } = {}) {
  const senses = syncRootSenses(db, rootCardId);
  syncRelations(db, rootCardId, branches || []);
  return { senses };
}

/** 读取某卡已落库的词条结构化信息（义项 + 记忆树溯源项统计）。 */
function loadEntry(db, cardId) {
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-ENTRY-001' };
  const senses = loadSenses(db, id);
  let relations = [];
  try {
    relations = db.prepare(`
      SELECT branch, text, gloss, pos, source, verify_status, child_card_id
      FROM word_relations WHERE root_card_id = ? ORDER BY branch, text
    `).all(id).map((row) => ({ ...row, sourceLabel: SOURCE_LABELS[row.source] || row.source || '' }));
  } catch { relations = []; }
  const card = cardRowOf(db, id);
  const verifyCount = { built: 0, derived: 0, pending: 0, verified: 0 };
  for (const row of relations) {
    if (verifyCount[row.verify_status] !== undefined) verifyCount[row.verify_status] += 1;
  }
  return {
    ok: true,
    cardId: id,
    focusEn: card?.focus_en || '',
    verifyStatus: card ? (db.prepare('SELECT verify_status FROM translation_cards WHERE id = ?').get(id)?.verify_status || 'built') : '',
    senses,
    relations,
    counts: verifyCount,
  };
}

module.exports = {
  VERIFY,
  SOURCE_LABELS,
  ensureEntrySchema,
  syncTree,
  syncRootSenses,
  syncRelations,
  loadSenses,
  loadEntry,
};
