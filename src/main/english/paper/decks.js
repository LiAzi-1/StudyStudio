'use strict';
/**
 * 试卷文件夹（T-PR-P2-01）：命名唯一来源、创建/复用、改名同步、删夹/删卷、
 * 历史「真题卷」按出处拆分（预览 → 确认 → 单事务 → 7 天回滚）。
 */
const crypto = require('crypto');
const { makeError } = require('../errors.js');
const { normalizeTitle, sanitizeDeckName } = require('./normalize.js');
const { matchPaper } = require('./migrate.js');

const PREFIX = '真题卷 · ';
const LEGACY_DECK = '真题卷';
const READING_DECK = '阅读词汇';
const SUBJECT = '英语';
const MAX_NAME = 60;
const PREVIEW_TTL = 10 * 60 * 1000;
const DEFAULT_ROLLBACK_DAYS = 7;

const ctx = { getDb: null };
const previewCache = new Map();

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('试卷文件夹服务尚未初始化');
  return ctx.getDb();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function cleanTitle(value) {
  return sanitizeDeckName(String(value == null ? '' : value).trim());
}

function titleOf(paper = {}) {
  const raw = String(paper.title || '').trim();
  if (raw) return cleanTitle(raw);
  const file = String(paper.fileName || paper.file_name || '').trim();
  if (file) {
    const stem = file.replace(/\.[^.]+$/, '');
    const cleaned = cleanTitle(stem);
    if (cleaned && cleaned !== '未命名试卷') return cleaned;
  }
  return '未命名试卷';
}

function clampName(base, suffix = '') {
  const room = Math.max(1, MAX_NAME - suffix.length);
  let head = String(base || '');
  if (head.length > room) {
    head = head.slice(0, room).replace(/\s+$/, '').replace(/ ·\s*$/, '');
  }
  return `${head}${suffix}`;
}

function nameEntries(existingNames) {
  if (!existingNames) return [];
  if (existingNames instanceof Map) {
    return [...existingNames.values()].flat();
  }
  const list = Array.isArray(existingNames) ? existingNames : [...existingNames];
  return list.map((entry) => {
    if (typeof entry === 'string') return { name: entry, paperId: null, deckKind: '' };
    return {
      name: entry.name,
      paperId: entry.paperId ?? entry.paper_id ?? null,
      deckKind: entry.deckKind ?? entry.deck_kind ?? '',
    };
  });
}

function isTaken(candidate, paperId, entries) {
  return entries.some((entry) => entry.name === candidate
    && (entry.deckKind !== 'paper' || entry.paperId !== paperId));
}

function nameForPaper(paper = {}, options = {}) {
  const paperId = String(paper.id || paper.paperId || '');
  const entries = nameEntries(options.existingNames);
  const base = `${PREFIX}${titleOf(paper)}`;
  if (!isTaken(clampName(base), paperId, entries)) return clampName(base);

  const last4 = paperId.slice(-4) || '0000';
  const withId = clampName(base, ` · ${last4}`);
  if (!isTaken(withId, paperId, entries)) return withId;

  const short = crypto.createHash('sha1').update(paperId).digest('hex').slice(0, 2);
  return clampName(base, ` · ${last4} · ${short}`);
}

function deckRows() {
  return db().prepare('SELECT id, name, paper_id, deck_kind FROM translation_decks WHERE subject = ?').all(SUBJECT);
}

function namesFor(paper) {
  return nameForPaper(paper, { existingNames: deckRows() });
}

function findPaperDeck(paperId) {
  return db().prepare(`
    SELECT * FROM translation_decks
    WHERE paper_id = ? AND deck_kind = 'paper'
    LIMIT 1
  `).get(String(paperId || ''));
}

/**
 * 阅读词汇：真题卷标记统一汇入的固定词库（不再按卷分库）。
 * 只按名+科目查/建，避免和历史同名 manual 词库重复。
 */
function ensureReadingDeck() {
  const target = db();
  const existing = target.prepare(
    'SELECT * FROM translation_decks WHERE name = ? AND subject = ? ORDER BY created_at ASC LIMIT 1',
  ).get(READING_DECK, SUBJECT);
  if (existing) return existing;
  const now = nowIso();
  const deckId = makeId('trdeck');
  target.prepare('INSERT INTO translation_decks (id, name, subject, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(deckId, READING_DECK, SUBJECT, now, now);
  return target.prepare('SELECT * FROM translation_decks WHERE id = ?').get(deckId);
}

function linkPaperDeck(paperId, deckId) {
  db().prepare('UPDATE paper_documents SET deck_id = ?, updated_at = ? WHERE id = ?').run(deckId, nowIso(), paperId);
}

function ensureForPaper(paperId) {
  const target = db();
  const id = String(paperId || '');
  const paper = target.prepare('SELECT * FROM paper_documents WHERE id = ?').get(id);
  if (!paper) throw makeError('E-PAPER-401', { message: '试卷不存在，无法创建文件夹' });

  const existing = findPaperDeck(id);
  if (existing) {
    if (paper.deck_id !== existing.id) linkPaperDeck(id, existing.id);
    return existing;
  }

  try {
    return target.transaction(() => {
      const again = findPaperDeck(id);
      if (again) {
        linkPaperDeck(id, again.id);
        return again;
      }
      const name = namesFor(paper);
      const now = nowIso();
      const deckId = makeId('trdeck');
      target.prepare(`
        INSERT INTO translation_decks
          (id, name, subject, source_file, created_at, updated_at, deck_kind, paper_id, name_auto)
        VALUES (?, ?, ?, ?, ?, ?, 'paper', ?, 1)
      `).run(deckId, name, SUBJECT, paper.file_name || null, now, now, id);
      linkPaperDeck(id, deckId);
      return target.prepare('SELECT * FROM translation_decks WHERE id = ?').get(deckId);
    })();
  } catch (error) {
    const again = findPaperDeck(id);
    if (again) {
      linkPaperDeck(id, again.id);
      return again;
    }
    if (/UNIQUE|SQLITE_CONSTRAINT/.test(String(error?.message || ''))) {
      throw makeError('E-PAPER-402');
    }
    throw makeError('E-PAPER-401', { message: error?.message || '试卷文件夹创建失败' });
  }
}

function renamePaper({ paperId, title } = {}) {
  const target = db();
  const id = String(paperId || '');
  const paper = target.prepare('SELECT * FROM paper_documents WHERE id = ?').get(id);
  if (!paper) return { ok: false, code: 'E-PAPER-404', message: '试卷不存在或已被删除' };

  const nextTitle = String(title || '').trim();
  if (!nextTitle) return { ok: false, code: 'E-PAPER-405', message: '试卷标题不能为空' };

  try {
    return target.transaction(() => {
      const now = nowIso();
      const next = { ...paper, title: nextTitle };
      target.prepare(`
        UPDATE paper_documents SET title = ?, title_norm = ?, updated_at = ? WHERE id = ?
      `).run(nextTitle, normalizeTitle(nextTitle), now, id);

      const deck = target.prepare(`
        SELECT * FROM translation_decks WHERE id = ? AND deck_kind = 'paper'
      `).get(paper.deck_id || '');
      if (!deck) return { ok: true, renamed: true, deckNameChanged: false, reason: 'no_deck' };
      if (Number(deck.name_auto) !== 1) {
        return { ok: true, renamed: true, deckNameChanged: false, reason: 'manual_name', deckName: deck.name };
      }

      const nextName = namesFor(next);
      if (nextName === deck.name) {
        return { ok: true, renamed: true, deckNameChanged: false, deckName: nextName };
      }
      target.prepare('UPDATE translation_decks SET name = ?, updated_at = ? WHERE id = ?').run(nextName, now, deck.id);
      return { ok: true, renamed: true, deckNameChanged: true, deckName: nextName };
    })();
  } catch (error) {
    throw makeError('E-PAPER-405', { message: error?.message || '试卷文件夹改名失败' });
  }
}

/**
 * 删夹：卡片随夹删除（既有语义），同事务解除 paper_documents.deck_id。
 * 返回 { ok, removedCards, deckName }。
 */
function removeDeck({ deckId } = {}) {
  const target = db();
  const deck = target.prepare('SELECT * FROM translation_decks WHERE id = ?').get(String(deckId || ''));
  if (!deck) return { ok: false, code: 'E-PAPER-404', message: '文件夹不存在' };
  if (deck.deck_kind !== 'paper') {
    return { ok: false, code: 'E-PAPER-405', message: '仅支持删除试卷文件夹' };
  }
  const removedCards = target.transaction(() => {
    target.prepare('UPDATE translation_cards SET deleted_at = ?, updated_at = ? WHERE deck_id = ? AND COALESCE(deleted_at, \'\') = \'\'')
      .run(nowIso(), nowIso(), deck.id);
    if (deck.paper_id) target.prepare('UPDATE paper_documents SET deck_id = NULL, updated_at = ? WHERE id = ?').run(nowIso(), deck.paper_id);
    target.prepare('DELETE FROM translation_decks WHERE id = ?').run(deck.id);
    return deck;
  })();
  return { ok: true, deckName: removedCards.name };
}

/**
 * 删卷不删夹：文件夹降级为 manual，断开 paper_id 以免悬空唯一索引。
 */
function detachPaperDeck(paperId) {
  const target = db();
  const id = String(paperId || '');
  const paper = target.prepare('SELECT deck_id FROM paper_documents WHERE id = ?').get(id);
  const deck = (paper?.deck_id ? target.prepare('SELECT * FROM translation_decks WHERE id = ?').get(paper.deck_id) : null)
    || findPaperDeck(id);
  if (!deck) return { ok: true, detached: false };
  target.prepare(`
    UPDATE translation_decks SET deck_kind = 'manual', paper_id = NULL, updated_at = ? WHERE id = ?
  `).run(nowIso(), deck.id);
  return { ok: true, detached: true, deckId: deck.id, deckName: deck.name };
}

function resolveSourceDeck(sourceDeckId) {
  const target = db();
  if (sourceDeckId) {
    return target.prepare('SELECT * FROM translation_decks WHERE id = ?').get(String(sourceDeckId)) || null;
  }
  return target.prepare(`
    SELECT * FROM translation_decks
    WHERE name = ? AND subject = ?
    ORDER BY created_at DESC LIMIT 1
  `).get(LEGACY_DECK, SUBJECT) || null;
}

function sourceCards(deckId) {
  return db().prepare(`
    SELECT * FROM translation_cards
    WHERE deck_id = ? AND COALESCE(deleted_at, '') = ''
      AND (origin = 'paper' OR source_type = 'paper')
    ORDER BY created_at ASC
  `).all(deckId);
}

function buildPreview(sourceDeck) {
  const target = db();
  const cards = sourceCards(sourceDeck.id);
  const targets = new Map();
  const unresolved = [];

  for (const card of cards) {
    const ref = String(card.source_ref || '').trim();
    const paper = ref ? matchPaper(target, ref) : null;
    if (!paper) {
      unresolved.push({
        cardId: card.id,
        promptZh: card.prompt_zh || '',
        focusEn: card.focus_en || card.pattern_en || '',
        reasonCode: ref ? 'paper_not_found' : 'source_ref_missing',
      });
      continue;
    }
    const bucket = targets.get(paper.id) || { paperId: paper.id, title: paper.title, cards: [] };
    bucket.cards.push({ cardId: card.id, promptZh: card.prompt_zh || '', focusEn: card.focus_en || card.pattern_en || '' });
    targets.set(paper.id, bucket);
  }

  const rows = deckRows();
  const list = [...targets.values()].map((bucket) => ({
    ...bucket,
    deckName: nameForPaper({ id: bucket.paperId, title: bucket.title }, { existingNames: rows }),
  }));

  return {
    sourceDeck: { id: sourceDeck.id, name: sourceDeck.name },
    targets: list,
    unresolved,
    affectedCards: cards.length,
  };
}

function fingerprint(preview) {
  const paperIds = preview.targets.map((item) => item.paperId).sort();
  const cardIds = preview.targets.flatMap((item) => item.cards.map((card) => card.cardId)).concat(preview.unresolved.map((item) => item.cardId)).sort();
  const names = preview.targets.map((item) => `${item.paperId}=${item.deckName}`).sort();
  return crypto.createHash('sha1').update(`${paperIds.join(',')}|${cardIds.join(',')}|${names.join(',')}`).digest('hex').slice(0, 16);
}

function splitPreview({ sourceDeckId } = {}) {
  const sourceDeck = resolveSourceDeck(sourceDeckId);
  if (!sourceDeck) return { ok: false, code: 'E-PAPER-403', message: '未找到可拆分的来源文件夹' };
  if (sourceDeck.deck_kind === 'paper') {
    return { ok: false, code: 'E-PAPER-403', message: '该文件夹已经是试卷文件夹' };
  }

  const preview = buildPreview(sourceDeck);
  const token = `${crypto.createHash('sha1').update(`${fingerprint(preview)}|${Date.now()}`).digest('hex').slice(0, 16)}`;
  previewCache.set(token, {
    token,
    sourceDeckId: sourceDeck.id,
    fingerprint: fingerprint(preview),
    preview,
    expiresAt: Date.now() + PREVIEW_TTL,
  });

  return {
    ok: true,
    previewToken: token,
    sourceDeck: preview.sourceDeck,
    targets: preview.targets.map((item) => ({
      paperId: item.paperId,
      title: item.title,
      deckName: item.deckName,
      cardCount: item.cards.length,
    })),
    affectedCards: preview.affectedCards,
    unresolvedCards: preview.unresolved,
    expiresAt: new Date(Date.now() + PREVIEW_TTL).toISOString(),
  };
}

function rollbackDays() {
  try {
    const row = db().prepare("SELECT value FROM english_settings WHERE key = 'paper_split_rollback_days'").get();
    const value = Number(row?.value);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_ROLLBACK_DAYS;
  } catch {
    return DEFAULT_ROLLBACK_DAYS;
  }
}

function splitApply({ previewToken } = {}) {
  const cached = previewCache.get(String(previewToken || ''));
  if (!cached || cached.expiresAt < Date.now()) {
    previewCache.delete(String(previewToken || ''));
    return { ok: false, code: 'E-PAPER-403' };
  }

  const sourceDeck = resolveSourceDeck(cached.sourceDeckId);
  if (!sourceDeck) return { ok: false, code: 'E-PAPER-403' };
  const fresh = buildPreview(sourceDeck);
  if (fingerprint(fresh) !== cached.fingerprint) return { ok: false, code: 'E-PAPER-403' };

  const target = db();
  const batchId = makeId('split');
  const report = { moved: 0, skipped: 0, unresolved: 0, rows: [] };

  try {
    target.transaction(() => {
      const now = nowIso();
      target.prepare(`
        INSERT INTO paper_split_batches
          (id, source_deck_id, preview_token, affected_count, moved, unresolved, status, created_at, applied_at)
        VALUES (?, ?, ?, ?, 0, 0, 'running', ?, ?)
      `).run(batchId, sourceDeck.id, cached.token, cached.preview.affectedCards, now, now);

      const insertItem = target.prepare(`
        INSERT INTO paper_split_items
          (id, batch_id, card_id, from_deck_id, to_deck_id, paper_id, result, reason_code, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const entry of cached.preview.targets) {
        const deck = ensureForPaper(entry.paperId);
        for (const card of entry.cards) {
          const row = target.prepare('SELECT deck_id FROM translation_cards WHERE id = ?').get(card.cardId);
          if (!row) {
            report.unresolved += 1;
            report.rows.push({ cardId: card.cardId, result: 'unresolved', paperId: entry.paperId, deckName: deck.name, reasonCode: 'card_missing' });
            insertItem.run(makeId('splititem'), batchId, card.cardId, sourceDeck.id, null, entry.paperId, 'unresolved', 'card_missing', now);
            continue;
          }
          if (row.deck_id === deck.id) {
            report.skipped += 1;
            report.rows.push({ cardId: card.cardId, result: 'skipped', paperId: entry.paperId, deckName: deck.name, reasonCode: 'already_in_deck' });
            insertItem.run(makeId('splititem'), batchId, card.cardId, sourceDeck.id, deck.id, entry.paperId, 'skipped', 'already_in_deck', now);
            continue;
          }
          target.prepare('UPDATE translation_cards SET deck_id = ?, updated_at = ? WHERE id = ?').run(deck.id, now, card.cardId);
          report.moved += 1;
          report.rows.push({ cardId: card.cardId, result: 'moved', paperId: entry.paperId, deckName: deck.name, reasonCode: null });
          insertItem.run(makeId('splititem'), batchId, card.cardId, sourceDeck.id, deck.id, entry.paperId, 'moved', null, now);
        }
        target.prepare('UPDATE paper_split_batches SET target_deck_id = ? WHERE id = ?').run(deck.id, batchId);
      }

      for (const item of cached.preview.unresolved) {
        report.unresolved += 1;
        report.rows.push({ cardId: item.cardId, result: 'unresolved', paperId: null, deckName: null, reasonCode: item.reasonCode });
        insertItem.run(makeId('splititem'), batchId, item.cardId, sourceDeck.id, null, null, 'unresolved', item.reasonCode, now);
      }

      target.prepare(`
        UPDATE paper_split_batches SET
          status = 'applied', moved = ?, unresolved = ?, moved_count = ?, unresolved_count = ?
        WHERE id = ?
      `).run(report.moved, report.unresolved, report.moved, report.unresolved, batchId);
    })();
  } catch (error) {
    previewCache.delete(cached.token);
    throw makeError('E-PAPER-405', { message: `拆分执行失败已整批回滚：${error?.message || ''}` });
  }

  previewCache.delete(cached.token);
  return { ok: true, batchId, ...report };
}

function splitRollback({ batchId } = {}) {
  const target = db();
  const batch = target.prepare('SELECT * FROM paper_split_batches WHERE id = ?').get(String(batchId || ''));
  if (!batch) return { ok: false, code: 'E-PAPER-403', message: '拆分批次不存在' };
  if (batch.rolled_back_at) return { ok: true, batchId: batch.id, restored: 0, removedDecks: 0, alreadyRolledBack: true };

  const appliedAt = new Date(batch.applied_at || batch.created_at || Date.now()).getTime();
  if (Date.now() - appliedAt > rollbackDays() * 24 * 60 * 60 * 1000) {
    return { ok: false, code: 'E-PAPER-404' };
  }

  const items = target.prepare("SELECT * FROM paper_split_items WHERE batch_id = ? AND result = 'moved'").all(batch.id);
  const removedDecks = [];
  const restored = target.transaction(() => {
    const now = nowIso();
    let count = 0;
    for (const item of items) {
      const card = target.prepare('SELECT id FROM translation_cards WHERE id = ?').get(item.card_id);
      if (!card) continue;
      target.prepare('UPDATE translation_cards SET deck_id = ?, updated_at = ? WHERE id = ?').run(item.from_deck_id, now, item.card_id);
      count += 1;
    }
    const targetDeckIds = [...new Set(items.map((item) => item.to_deck_id).filter(Boolean))];
    for (const deckId of targetDeckIds) {
      const remaining = target.prepare('SELECT COUNT(*) AS n FROM translation_cards WHERE deck_id = ?').get(deckId).n;
      if (remaining === 0) {
        const deck = target.prepare("SELECT * FROM translation_decks WHERE id = ? AND deck_kind = 'paper'").get(deckId);
        if (deck) {
          target.prepare('DELETE FROM translation_decks WHERE id = ?').run(deckId);
          if (deck.paper_id) target.prepare('UPDATE paper_documents SET deck_id = NULL WHERE id = ?').run(deck.paper_id);
          removedDecks.push(deck.name);
        }
      }
    }
    target.prepare("UPDATE paper_split_batches SET status = 'rolled_back', rolled_back_at = ? WHERE id = ?").run(now, batch.id);
    return count;
  })();

  return { ok: true, batchId: batch.id, restored, removedDecks: removedDecks.length, removedDeckNames: removedDecks };
}

function splitBatches({ limit = 20 } = {}) {
  const size = Math.min(100, Math.max(1, Number(limit) || 20));
  return {
    ok: true,
    items: db().prepare(`
      SELECT id, source_deck_id, status, affected_count, moved, unresolved, applied_at, rolled_back_at, created_at
      FROM paper_split_batches ORDER BY created_at DESC LIMIT ?
    `).all(size),
  };
}

module.exports = {
  nameForPaper,
  ensureForPaper,
  ensureReadingDeck,
  READING_DECK,
  renamePaper,
  removeDeck,
  detachPaperDeck,
  splitPreview,
  splitApply,
  splitRollback,
  splitBatches,
  attach,
};