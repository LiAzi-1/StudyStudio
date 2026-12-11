'use strict';
/**
 * 英译中练习（P3-02）：独立会话与记录，不写 translation_reviews / practice_records / card_sessions，
 * 不改 due_at，不 import 复习调度；fsrs_applied 由表级 CHECK 双保险。
 */
const crypto = require('crypto');
const { makeError } = require('../errors.js');
const { zhScore } = require('../../../shared/paperText.js');
const { normalizeText } = require('./normalize.js');
const { clampSetting } = require('./constants.js');

const MODE = 'en_to_zh';
const ctx = { getDb: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('练习服务尚未初始化');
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

function setting(key, fallback) {
  try {
    const row = db().prepare('SELECT value FROM english_settings WHERE key = ?').get(key);
    if (!row) return fallback;
    const numeric = Number(row.value);
    return Number.isFinite(numeric) ? numeric : fallback;
  } catch {
    return fallback;
  }
}

function thresholds() {
  const correct = clampSetting('paper_zh_correct_ratio', setting('paper_zh_correct_ratio', 0.85));
  let partial = clampSetting('paper_zh_partial_ratio', setting('paper_zh_partial_ratio', 0.6));
  if (partial >= correct) partial = Math.max(0.4, Number((correct - 0.05).toFixed(2)));
  return { correct, partial };
}

function findOpen(paperId) {
  const target = db();
  if (paperId) {
    return target.prepare(`
      SELECT * FROM paper_practice_sessions
      WHERE status = 'open' AND paper_id = ? ORDER BY started_at DESC LIMIT 1
    `).get(paperId);
  }
  return target.prepare(`
    SELECT * FROM paper_practice_sessions
    WHERE status = 'open' AND paper_id IS NULL ORDER BY started_at DESC LIMIT 1
  `).get();
}

function poolRows({ paperId, excludeSessionId, size }) {
  const target = db();
  const clauses = [
    's.is_deleted = 0',
    "s.parse_status IN ('rule','ai','ai_confirmed')",
    "EXISTS (SELECT 1 FROM paper_marks m WHERE m.sentence_id = s.id AND m.mark_kind = 'sentence' AND m.is_deleted = 0)",
  ];
  const params = [];
  if (paperId) { clauses.push('s.paper_id = ?'); params.push(paperId); }
  if (excludeSessionId) {
    clauses.push('s.id NOT IN (SELECT sentence_id FROM paper_practice_records WHERE session_id = ?)');
    params.push(excludeSessionId);
  }
  const order = paperId
    ? 'p.idx ASC, s.start_offset ASC'
    : 'CASE WHEN s.last_practiced_at IS NULL THEN 0 ELSE 1 END ASC, s.last_practiced_at ASC, s.created_at DESC';

  return target.prepare(`
    SELECT s.id, s.paper_id, s.text, s.paragraph_id, s.start_offset, s.parse_status,
      p.idx AS paragraph_idx
    FROM paper_sentences s
    JOIN paper_paragraphs p ON p.id = s.paragraph_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY ${order}
    LIMIT ?
  `).all(...params, size);
}

function openSession({ paperId = '', crossPaper = false, limit = 0 } = {}) {
  const target = db();
  const scope = crossPaper ? '' : String(paperId || '');
  if (!scope && !crossPaper) return { ok: false, code: 'E-PAPER-601', message: '缺少试卷' };

  const existing = findOpen(scope || null);
  if (existing) {
    return {
      ok: true,
      reused: true,
      session: {
        id: existing.id,
        mode: existing.mode || MODE,
        planned: Number(existing.planned_count || existing.planned || 0),
        done: Number(existing.done_count || 0),
        status: existing.status,
      },
    };
  }

  target.prepare(`
    UPDATE paper_practice_sessions SET status = 'abandoned', closed_at = ? WHERE status = 'open'
  `).run(nowIso());

  const planned = Math.min(
    50,
    Math.max(1, Number(limit) || clampSetting('paper_practice_per_session', setting('paper_practice_per_session', 20))),
  );
  const rows = poolRows({ paperId: scope || null, size: planned });
  const id = makeId('pps');
  const now = nowIso();
  target.prepare(`
    INSERT INTO paper_practice_sessions
      (id, paper_id, mode, status, planned, answered, planned_count, done_count, completed_count, skipped_count, started_at)
    VALUES (?, ?, ?, 'open', ?, 0, ?, 0, 0, 0, ?)
  `).run(id, scope || null, MODE, rows.length, rows.length, now);

  return {
    ok: true,
    reused: false,
    session: { id, mode: MODE, planned: rows.length, done: 0, status: 'open' },
  };
}

function next({ sessionId } = {}) {
  const target = db();
  const session = target.prepare('SELECT * FROM paper_practice_sessions WHERE id = ?').get(String(sessionId || ''));
  if (!session) return { ok: false, code: 'E-PAPER-601' };
  if (session.status !== 'open') return { ok: false, code: 'E-PAPER-602' };

  const done = target.prepare('SELECT COUNT(*) AS n FROM paper_practice_records WHERE session_id = ?').get(session.id).n;
  const planned = Number(session.planned_count || session.planned || 0);
  if (done >= planned) return { ok: true, done: true, counts: countsOf(session.id) };

  const rows = poolRows({ paperId: session.paper_id || null, excludeSessionId: session.id, size: 1 });
  if (!rows.length) return { ok: true, done: true, counts: countsOf(session.id) };

  const row = rows[0];
  return {
    ok: true,
    done: false,
    item: {
      sentenceId: row.id,
      text: row.text,
      paperId: row.paper_id,
      paragraphIdx: row.paragraph_idx,
      index: done + 1,
      planned,
    },
    counts: countsOf(session.id),
  };
}

function referenceOf(sentence) {
  if (sentence.zh_manual) return { zh: sentence.zh_manual, source: 'manual' };
  if (sentence.parse_json) {
    try {
      const parsed = JSON.parse(sentence.parse_json);
      if (parsed?.zh) return { zh: parsed.zh, source: 'ai' };
    } catch { /* 忽略坏 JSON */ }
  }
  return { zh: '', source: 'none' };
}

function countsOf(sessionId) {
  const row = db().prepare(`
    SELECT planned_count AS planned, done_count AS actions, completed_count AS completed, skipped_count AS skipped
    FROM paper_practice_sessions WHERE id = ?
  `).get(sessionId);
  return {
    planned: Number(row?.planned || 0),
    actions: Number(row?.actions || 0),
    completed: Number(row?.completed || 0),
    skipped: Number(row?.skipped || 0),
  };
}

function loadSentence(sentenceId) {
  return db().prepare(`
    SELECT s.* FROM paper_sentences s
    WHERE s.id = ? AND s.is_deleted = 0
      AND s.parse_status IN ('rule','ai','ai_confirmed')
      AND EXISTS (SELECT 1 FROM paper_marks m WHERE m.sentence_id = s.id AND m.mark_kind = 'sentence' AND m.is_deleted = 0)
  `).get(String(sentenceId || ''));
}

function writeRecord(session, sentence, { answer, score, verdict, isSkipped, hintLevel, durationMs, thresholdsValue }) {
  const target = db();
  const now = nowIso();
  target.prepare(`
    INSERT INTO paper_practice_records
      (id, session_id, sentence_id, paper_id, user_answer, score, verdict, threshold_json,
       duration_ms, created_at, action_count, fsrs_applied, is_skipped, hint_level)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)
  `).run(
    makeId('ppr'), session.id, sentence.id, sentence.paper_id || session.paper_id || null,
    String(answer || ''), score, verdict, JSON.stringify(thresholdsValue),
    Math.max(0, Number(durationMs) || 0), now, isSkipped ? 1 : 0, Math.min(3, Math.max(0, Number(hintLevel) || 0)),
  );

  target.prepare(`
    UPDATE paper_practice_sessions SET
      answered = answered + 1, done_count = done_count + 1,
      completed_count = completed_count + ?, skipped_count = skipped_count + ?
    WHERE id = ?
  `).run(verdict === 'correct' || verdict === 'partial' ? 1 : 0, isSkipped ? 1 : 0, session.id);

  target.prepare(`
    UPDATE paper_sentences SET practice_status = 'practiced', practice_count = practice_count + 1,
      last_practiced_at = ?, updated_at = ? WHERE id = ?
  `).run(now, now, sentence.id);
}

function submit({ sessionId, sentenceId, answer, hintLevel = 0, durationMs = 0 } = {}) {
  const target = db();
  const session = target.prepare('SELECT * FROM paper_practice_sessions WHERE id = ?').get(String(sessionId || ''));
  if (!session) return { ok: false, code: 'E-PAPER-601' };
  if (session.status !== 'open') return { ok: false, code: 'E-PAPER-602' };

  const value = normalizeText(answer);
  if (!value) return { ok: false, code: 'E-PAPER-603', message: '作答为空' };

  const sentence = loadSentence(sentenceId);
  if (!sentence) return { ok: false, code: 'E-PAPER-602', message: '句子未解析或未勾画，不能练习' };
  const answered = target.prepare(`
    SELECT id FROM paper_practice_records WHERE session_id = ? AND sentence_id = ? LIMIT 1
  `).get(session.id, sentence.id);
  if (answered) return { ok: false, code: 'E-PAPER-602', message: '这句已作答，请换下一句' };

  const reference = referenceOf(sentence);
  const limits = thresholds();
  const score = reference.zh ? zhScore(value, reference.zh) : 0;
  let verdict = 'wrong';
  if (reference.zh) {
    if (score >= limits.correct) verdict = 'correct';
    else if (score >= limits.partial) verdict = 'partial';
  }

  try {
    target.transaction(() => {
      writeRecord(session, sentence, {
        answer: value, score, verdict, isSkipped: false, hintLevel, durationMs, thresholdsValue: limits,
      });
    })();
  } catch (error) {
    return { ok: false, code: 'E-PAPER-604', message: error?.message || '判分记录失败' };
  }

  return {
    ok: true,
    verdict,
    score,
    isCompleted: verdict === 'correct' || verdict === 'partial',
    reference: { zh: reference.zh, source: reference.source },
    referenceAvailable: Boolean(reference.zh),
    counts: countsOf(session.id),
  };
}

function skip({ sessionId, sentenceId, hintLevel = 0 } = {}) {
  const target = db();
  const session = target.prepare('SELECT * FROM paper_practice_sessions WHERE id = ?').get(String(sessionId || ''));
  if (!session) return { ok: false, code: 'E-PAPER-601' };
  if (session.status !== 'open') return { ok: false, code: 'E-PAPER-602' };

  const sentence = loadSentence(sentenceId);
  if (!sentence) return { ok: false, code: 'E-PAPER-602', message: '句子未解析或未勾画，不能练习' };
  const answered = target.prepare(`
    SELECT id FROM paper_practice_records WHERE session_id = ? AND sentence_id = ? LIMIT 1
  `).get(session.id, sentence.id);
  if (answered) return { ok: false, code: 'E-PAPER-602', message: '这句已作答，请换下一句' };

  try {
    target.transaction(() => {
      writeRecord(session, sentence, {
        answer: '', score: 0, verdict: 'skipped', isSkipped: true, hintLevel, durationMs: 0, thresholdsValue: thresholds(),
      });
    })();
  } catch (error) {
    return { ok: false, code: 'E-PAPER-604', message: error?.message || '记录跳过失败' };
  }

  return { ok: true, verdict: 'skipped', isCompleted: false, counts: countsOf(session.id) };
}

function close({ sessionId } = {}) {
  const target = db();
  const session = target.prepare('SELECT * FROM paper_practice_sessions WHERE id = ?').get(String(sessionId || ''));
  if (!session) return { ok: false, code: 'E-PAPER-601' };
  if (session.status === 'open') {
    target.prepare("UPDATE paper_practice_sessions SET status = 'closed', closed_at = ? WHERE id = ?").run(nowIso(), session.id);
  }
  return { ok: true, sessionId: session.id, counts: countsOf(session.id) };
}

function stats({ date = today() } = {}) {
  const target = db();
  const rows = target.prepare(`
    SELECT paper_id, verdict, COUNT(*) AS n FROM paper_practice_records
    WHERE substr(created_at, 1, 10) = ? GROUP BY paper_id, verdict
  `).all(date);

  const todayStats = { completed: 0, actions: 0, skipped: 0, correct: 0, partial: 0, wrong: 0, accuracy: null };
  const byPaper = new Map();
  for (const row of rows) {
    const count = Number(row.n) || 0;
    const bucket = byPaper.get(row.paper_id || '') || { paperId: row.paper_id || '', completed: 0, actions: 0, skipped: 0, correct: 0, partial: 0, wrong: 0 };
    todayStats.actions += count;
    bucket.actions += count;
    if (row.verdict === 'skipped') { todayStats.skipped += count; bucket.skipped += count; }
    if (row.verdict === 'correct') { todayStats.correct += count; todayStats.completed += count; bucket.correct += count; bucket.completed += count; }
    if (row.verdict === 'partial') { todayStats.partial += count; todayStats.completed += count; bucket.partial += count; bucket.completed += count; }
    if (row.verdict === 'wrong') { todayStats.wrong += count; bucket.wrong += count; }
    byPaper.set(row.paper_id || '', bucket);
  }
  if (todayStats.actions > 0) {
    todayStats.accuracy = Number((((todayStats.correct + todayStats.partial) / todayStats.actions).toFixed(4)));
  }
  return { ok: true, date, today: todayStats, byPaper: [...byPaper.values()] };
}

module.exports = {
  openSession,
  next,
  submit,
  skip,
  close,
  stats,
  attach,
};