'use strict';
/**
 * 卡片附注（T-M2-08 / T-M2-09）。
 * 附注只写入 note/note_source/note_updated_at；重建词库前先转存 note_orphans。
 */

const { focusKey: makeFocusKey } = require('../paper/normalize.js');

const ctx = { getDb: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('附注服务尚未初始化');
  return ctx.getDb();
}

/**
 * 解析「单词级」归属键（lemma / focus_key）：优先用调用方传入的 focusKey（规范化后），
 * 否则回退读卡片自身 lemma，再退到 focus_en。笔记按此键跨词库共享，四级/考研同词共用同一段笔记。
 */
function resolveLemma(cardId, focusKey) {
  let lemma = String(focusKey || '').trim();
  if (!lemma && cardId) {
    const row = db().prepare('SELECT lemma, focus_en FROM translation_cards WHERE id = ?').get(String(cardId));
    lemma = String((row && row.lemma) || '').trim() || makeFocusKey((row && row.focus_en) || '');
  }
  return makeFocusKey(lemma) || lemma;
}

function setNote({ cardId, focusKey, note, source = 'user' } = {}) {
  const text = String(note == null ? '' : note).trim().slice(0, 2000);
  const now = new Date().toISOString();
  const lemma = resolveLemma(cardId, focusKey);
  let changes = 0;
  db().transaction(() => {
    // 数据联通：按单词把笔记同步到所有同词卡片（跨词库共用）；不动其他卡的 updated_at，避免打乱复习顺序
    if (lemma) {
      const shared = db().prepare(`
        UPDATE translation_cards SET note = ?, note_source = ?, note_updated_at = ?
        WHERE COALESCE(lemma, '') = ? AND COALESCE(deleted_at, '') = ''
      `).run(text || null, String(source), now, lemma);
      changes = shared.changes;
    }
    // 当前卡始终写入（并更新 updated_at）；无 lemma 或未匹配时作为兜底写入点
    if (cardId) {
      const own = db().prepare(`
        UPDATE translation_cards SET note = ?, note_source = ?, note_updated_at = ?, updated_at = ?
        WHERE id = ?
      `).run(text || null, String(source), now, now, String(cardId));
      if (own.changes > 0) changes = Math.max(changes, own.changes);
    }
  })();
  return { ok: changes > 0, note: text };
}

function getNote({ cardId, focusKey } = {}) {
  const row = db().prepare('SELECT note, note_source, note_updated_at FROM translation_cards WHERE id = ?').get(String(cardId || ''));
  let note = row ? (row.note || '') : '';
  let source = row ? (row.note_source || '') : '';
  let updatedAt = row ? (row.note_updated_at || '') : '';
  let shared = false;
  // 数据联通：本卡没笔记时，找同词（lemma 相同）其他卡片的笔记，四级/考研互通
  if (!note) {
    const lemma = resolveLemma(cardId, focusKey);
    if (lemma) {
      const other = db().prepare(`
        SELECT note, note_source, note_updated_at FROM translation_cards
        WHERE COALESCE(lemma, '') = ? AND note IS NOT NULL AND note <> ''
          AND COALESCE(deleted_at, '') = ''
        ORDER BY COALESCE(note_updated_at, '') DESC LIMIT 1
      `).get(lemma);
      if (other) {
        note = other.note || '';
        source = other.note_source || '';
        updatedAt = other.note_updated_at || '';
        shared = true;
      }
    }
  }
  if (!row && !note) return { ok: false, code: 'E-PRAC-009' };
  return { ok: true, note, source, updatedAt, shared };
}

function archiveNotesForRebuild() {
  const now = new Date().toISOString();
  const result = db().prepare(`
    INSERT OR IGNORE INTO note_orphans (id, card_id, note, source, created_at, claimed_at)
    SELECT 'orphan-' || id, id, note, note_source, ?, NULL
    FROM translation_cards WHERE note IS NOT NULL AND note <> ''
  `).run(now);
  return { archived: result.changes };
}

function listOrphans({ limit = 200 } = {}) {
  return db().prepare(`
    SELECT * FROM note_orphans WHERE claimed_at IS NULL
    ORDER BY created_at DESC LIMIT ?
  `).all(Math.min(Math.max(Number(limit) || 200, 1), 500));
}

function claimOrphan({ id, cardId } = {}) {
  const row = db().prepare('SELECT * FROM note_orphans WHERE id = ? AND claimed_at IS NULL').get(String(id || ''));
  if (!row) return { ok: false, code: 'E-PRAC-009' };
  const now = new Date().toISOString();
  db().transaction(() => {
    db().prepare('UPDATE translation_cards SET note = ?, note_source = ?, note_updated_at = ?, updated_at = ? WHERE id = ?')
      .run(row.note, row.source || 'orphan', now, now, String(cardId || ''));
    db().prepare('UPDATE note_orphans SET card_id = ?, claimed_at = ? WHERE id = ?').run(String(cardId || ''), now, row.id);
  })();
  return { ok: true };
}

module.exports = { attach, setNote, getNote, archiveNotesForRebuild, listOrphans, claimOrphan };