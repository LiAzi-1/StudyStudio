'use strict';
/**
 * 手动改判（T-M2-07 / D8）。
 * 硬边界：24 小时内、最多 2 次、可撤回；只改调度档与 due_at，不改判分事实（score/verdict）。
 */

const { RATING_WINDOW_HOURS, RATING_MAX_ACTIONS } = require('../phrase/constants.js');

const ctx = { getDb: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('改判服务尚未初始化');
  return ctx.getDb();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function latestSnapshot(cardId) {
  return db().prepare(`
    SELECT * FROM card_sessions
    WHERE card_id = ? AND session_completed = 1 AND auto_snapshot IS NOT NULL
    ORDER BY closed_at DESC LIMIT 1
  `).get(String(cardId || ''));
}

function overrideRating({ cardId, newRating, confirm = false } = {}) {
  if (confirm !== true) return { ok: false, code: 'E-CONFIRM-REQUIRED', message: '改判需要确认' };
  const rating = Number(newRating);
  if (![1, 2, 3, 4].includes(rating)) return { ok: false, code: 'E-REV-104', message: '改判值必须是 1~4' };

  const session = latestSnapshot(cardId);
  if (!session) return { ok: false, code: 'E-REV-103', message: '没有可改判的自动档快照' };

  const closedAt = new Date(session.closed_at || session.opened_at).getTime();
  if (Date.now() - closedAt > RATING_WINDOW_HOURS * 3600 * 1000) {
    return { ok: false, code: 'E-REV-101', message: '改判窗口已过期（超过 24 小时）' };
  }

  const used = db().prepare('SELECT COUNT(*) AS n FROM rating_overrides WHERE card_id = ? AND undone_at IS NULL').get(String(cardId)).n;
  if (used >= RATING_MAX_ACTIONS) return { ok: false, code: 'E-REV-102', message: '改判次数已达上限（2 次）' };

  const snapshot = JSON.parse(session.auto_snapshot || '{}');
  const id = makeId('rovr');
  const now = new Date().toISOString();
  const baseDays = Math.max(1, Number(snapshot.scheduledDays) || 1);
  const days = rating === 1 ? 1 : rating === 2 ? 2 : rating === 3 ? baseDays : Math.ceil(baseDays * 1.5);
  const dueAt = new Date(Date.now() + days * 86400000).toISOString();

  db().transaction(() => {
    db().prepare(`
      INSERT INTO rating_overrides (id, card_id, session_id, original_rating, new_rating, auto_snapshot, action_count, created_at, undone_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, NULL)
    `).run(id, String(cardId), session.id, Number(snapshot.rating) || 0, rating, session.auto_snapshot, now);
    db().prepare('UPDATE translation_cards SET due_at = ?, state = ?, updated_at = ? WHERE id = ?')
      .run(dueAt, Number(snapshot.state) || 1, now, String(cardId));
  })();

  return { ok: true, overrideId: id, rating, dueAt };
}

function undoOverride({ overrideId, confirm = false } = {}) {
  if (confirm !== true) return { ok: false, code: 'E-CONFIRM-REQUIRED' };
  const row = db().prepare('SELECT * FROM rating_overrides WHERE id = ?').get(String(overrideId || ''));
  if (!row || row.undone_at) return { ok: false, code: 'E-REV-105', message: '没有可撤回的改判' };
  if (Date.now() - new Date(row.created_at).getTime() > RATING_WINDOW_HOURS * 3600 * 1000) {
    return { ok: false, code: 'E-REV-101' };
  }

  const snapshot = JSON.parse(row.auto_snapshot || '{}');
  const now = new Date().toISOString();
  db().transaction(() => {
    db().prepare('UPDATE translation_cards SET due_at = ?, state = ?, updated_at = ? WHERE id = ?')
      .run(snapshot.dueAt || null, Number(snapshot.state) || 0, now, row.card_id);
    db().prepare('UPDATE rating_overrides SET undone_at = ? WHERE id = ?').run(now, row.id);
  })();
  return { ok: true };
}

function getOverrideStats({ cardId = '' } = {}) {
  const clauses = ['1 = 1'];
  const params = [];
  if (cardId) { clauses.push('card_id = ?'); params.push(String(cardId)); }
  const row = db().prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN undone_at IS NULL THEN 1 ELSE 0 END) AS active
    FROM rating_overrides WHERE ${clauses.join(' AND ')}
  `).get(...params);
  return { total: row.total || 0, active: row.active || 0 };
}

module.exports = { attach, overrideRating, undoOverride, getOverrideStats };