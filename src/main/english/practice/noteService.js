'use strict';
/**
 * 卡片附注（T-M2-08 / T-M2-09）。
 * 附注只写入 note/note_source/note_updated_at；重建词库前先转存 note_orphans。
 */

const ctx = { getDb: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('附注服务尚未初始化');
  return ctx.getDb();
}

function setNote({ cardId, note, source = 'user' } = {}) {
  const text = String(note == null ? '' : note).trim().slice(0, 2000);
  const now = new Date().toISOString();
  const result = db().prepare(`
    UPDATE translation_cards SET note = ?, note_source = ?, note_updated_at = ?, updated_at = ?
    WHERE id = ?
  `).run(text || null, String(source), now, now, String(cardId || ''));
  return { ok: result.changes > 0, note: text };
}

function getNote({ cardId } = {}) {
  const row = db().prepare('SELECT note, note_source, note_updated_at FROM translation_cards WHERE id = ?').get(String(cardId || ''));
  return row ? { ok: true, note: row.note || '', source: row.note_source || '', updatedAt: row.note_updated_at || '' } : { ok: false, code: 'E-PRAC-009' };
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