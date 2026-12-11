'use strict';
/**
 * 练习服务（T-M1-07 / T-M1-08）。
 *
 * 物理隔离：不 require ts-fsrs，不写 translation_reviews / card_sessions /
 * translation_wrong_book，不修改任何调度列。
 */

const { buildShadowTarget, diffShadow } = require('./shadow.js');
const { buildPool, buildChoiceQuestion, buildTrueFalse, toClientQuestion, gradeQuiz } = require('./quiz.js');
const { PRACTICE_SHADOW_MAX_CARDS, PRACTICE_QUIZ_MAX } = require('../phrase/constants.js');
const { seedFrom } = require('./prng.js');
const types = require('./types.js');

const ctx = {
  getDb: null,
  listPracticeCards: null,
  getPracticeCard: null,
  listQuizPool: null,
  countOpenCardSessions: null,
};

const pendingQuestions = new Map();

function attach(options = {}) {
  for (const key of Object.keys(ctx)) {
    if (options[key] !== undefined && options[key] !== null) ctx[key] = options[key];
  }
}

function nowIso() {
  return new Date().toISOString();
}

function dayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function db() {
  if (!ctx.getDb) throw new Error('练习服务尚未初始化');
  return ctx.getDb();
}

function findOpenSession(sessionId) {
  return db().prepare("SELECT * FROM practice_sessions WHERE id = ? AND status = 'open'").get(String(sessionId || ''));
}

function openPracticeSession({ mode = 'shadow', deckId = '', cardIds = [] } = {}) {
  if (!['shadow', 'quiz'].includes(mode)) return { ok: false, code: 'E-PRAC-002', message: '未知练习模式' };
  const openCount = Number(ctx.countOpenCardSessions?.() || 0);
  if (openCount > 0) return { ok: false, code: 'E-PRAC-007', message: '存在未完成的复习卡次' };

  const database = db();
  database.prepare("UPDATE practice_sessions SET status = 'abandoned', closed_at = ? WHERE status = 'open'").run(nowIso());

  const cards = Array.isArray(cardIds) && cardIds.length
    ? cardIds.map((id) => ctx.getPracticeCard?.(id)).filter(Boolean)
    : (ctx.listPracticeCards?.({ mode, deckId }) || []);
  const limit = mode === 'shadow' ? PRACTICE_SHADOW_MAX_CARDS : PRACTICE_QUIZ_MAX;
  const planned = cards.slice(0, limit);
  const id = makeId('prsess');

  database.prepare(`
    INSERT INTO practice_sessions (id, mode, scope, deck_id, planned_questions, answered, status, started_at)
    VALUES (?, ?, ?, ?, ?, 0, 'open', ?)
  `).run(id, mode, deckId ? 'deck' : 'all', deckId || null, planned.length, nowIso());

  return {
    ok: true,
    sessionId: id,
    mode,
    planned: planned.length,
    cards: planned.map((card) => ({
      id: card.id,
      focusEn: card.focusEn,
      hintZh: card.hintZh,
      tag: card.tag,
      acceptedAnswers: card.acceptedAnswers || [],
      legacy: card.legacy || 0,
    })),
  };
}

function getPracticeQuestion({ sessionId, cardId, kind = 'quiz_choice' } = {}) {
  const session = findOpenSession(sessionId);
  if (!session) return { ok: false, code: 'E-PRAC-006', message: '练习会话已结束' };
  const card = ctx.getPracticeCard?.(cardId);
  if (!card || !card.focusEn) return { ok: false, code: 'E-PRAC-005', message: '该卡片没有可练习的考点' };

  if (kind === 'shadow') {
    const target = buildShadowTarget(card.focusEn);
    if (!target.ok) return { ok: false, code: target.disabledReason || 'E-PRAC-001' };
    return {
      ok: true,
      kind: 'shadow',
      target: { mode: target.mode, segments: target.segments },
      fingerprint: `${cardId}|shadow|${target.mode}`,
    };
  }

  const seeds = seedFrom(cardId, dayKey(), kind);
  const pool = ctx.listQuizPool?.({ cardId, deckId: card.deckId, limit: 300 }) || [];
  let question;
  if (kind === 'quiz_tf') {
    question = buildTrueFalse({ root: card, seed: seeds });
  } else {
    const built = buildPool({ root: card, candidates: pool });
    question = buildChoiceQuestion({ root: card, pool: built.pool, seed: seeds });
    if (question.degrade === 'choice_insufficient') {
      question = buildTrueFalse({ root: card, seed: seeds });
    }
  }
  if (question.degrade === 'E-PRAC-005' || !question.statement && !question.options) {
    return { ok: false, code: 'E-PRAC-005', message: '当前卡片不足以生成自测题' };
  }
  pendingQuestions.set(`${sessionId}:${cardId}:${question.kind}`, question);
  return { ok: true, ...toClientQuestion(question) };
}

function insertRecord(payload) {
  const database = db();
  database.prepare(`
    INSERT INTO practice_records (
      id, session_id, card_id, question_type, day, result, is_completed, is_skipped,
      action_count, fsrs_applied, hit_ratio, target_tokens, correct_tokens, diff_json,
      sub_mode, attempt_no, option_snapshot, correct_index, chosen_index, tf_is_true,
      tamper_note, duration_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    payload.id, payload.sessionId, payload.cardId, payload.questionType, payload.day,
    payload.result, payload.isCompleted, payload.isSkipped,
    payload.hitRatio ?? null, payload.targetTokens ?? null, payload.correctTokens ?? null,
    payload.diffJson || null, payload.subMode || null, payload.attemptNo || 1,
    payload.optionSnapshot || null, payload.correctIndex ?? null, payload.chosenIndex ?? null,
    payload.tfIsTrue ?? null, payload.tamperNote || null, payload.durationMs ?? null,
    nowIso(),
  );
  database.prepare('UPDATE practice_sessions SET answered = answered + 1 WHERE id = ?').run(payload.sessionId);
}

function submitPractice({ sessionId, cardId, questionType, answer = '', chosenKey = '', durationMs = 0 } = {}) {
  const session = findOpenSession(sessionId);
  if (!session) return { ok: false, code: 'E-PRAC-006', message: '练习会话已结束' };
  const card = ctx.getPracticeCard?.(cardId);
  if (!card) return { ok: false, code: 'E-PRAC-005' };

  const day = dayKey();
  const base = { id: makeId('prec'), sessionId, cardId, questionType, day, durationMs };

  if (questionType === 'shadow') {
    const target = buildShadowTarget(card.focusEn);
    const diff = diffShadow(answer, target);
    if (diff.incompleteReason === 'E-PRAC-003') {
      return { ok: false, code: 'E-PRAC-003', message: '请先输入内容再提交' };
    }
    const payload = {
      ...base,
      result: diff.isCompleted ? 'ok' : 'not_completed',
      isCompleted: diff.isCompleted ? 1 : 0,
      isSkipped: 0,
      hitRatio: diff.hitRatio,
      targetTokens: diff.targetTokens,
      correctTokens: diff.correctTokens,
      diffJson: JSON.stringify(diff.states),
      subMode: target.mode,
    };
    db().transaction(() => insertRecord(payload))();
    return { ok: true, recordId: payload.id, result: payload.result, correct: diff.isCompleted ? 1 : 0, hitRatio: diff.hitRatio };
  }

  if (questionType === 'quiz_choice' || questionType === 'quiz_tf') {
    const key = `${sessionId}:${cardId}:${questionType}`;
    const question = pendingQuestions.get(key);
    if (!question) return { ok: false, code: 'E-PRAC-006', message: '题目已失效，请重新出题' };
    pendingQuestions.delete(key);
    const grade = gradeQuiz(question, chosenKey);
    const correctIndex = question.options
      ? question.options.findIndex((option) => option.key === question.answerKey)
      : null;
    const chosenIndex = question.options
      ? question.options.findIndex((option) => option.key === String(chosenKey || ''))
      : null;
    const payload = {
      ...base,
      result: grade.correct ? 'ok' : 'wrong',
      isCompleted: grade.correct ? 1 : 0,
      isSkipped: 0,
      optionSnapshot: JSON.stringify(grade.optionSnapshot),
      correctIndex,
      chosenIndex,
      tfIsTrue: question.tfIsTrue ?? null,
      tamperNote: question.tamperNote || '',
    };
    db().transaction(() => insertRecord(payload))();
    return { ok: true, recordId: payload.id, result: payload.result, correct: grade.correct, answerKey: grade.answerKey };
  }

  return { ok: false, code: 'E-PRAC-002', message: '未知练习题型' };
}

function skipPractice({ sessionId, cardId, questionType } = {}) {
  const session = findOpenSession(sessionId);
  if (!session) return { ok: false, code: 'E-PRAC-006' };
  const payload = {
    id: makeId('prec'),
    sessionId,
    cardId,
    questionType,
    day: dayKey(),
    result: 'skipped',
    isCompleted: 0,
    isSkipped: 1,
  };
  db().transaction(() => insertRecord(payload))();
  return { ok: true, recordId: payload.id, result: 'skipped' };
}

function closePractice({ sessionId } = {}) {
  const session = findOpenSession(sessionId);
  if (!session) return { ok: true };
  db().prepare("UPDATE practice_sessions SET status = 'closed', closed_at = ? WHERE id = ?").run(nowIso(), String(sessionId));
  return { ok: true };
}

function getPracticeStats({ from = '', to = '', mode = '' } = {}) {
  const clauses = [];
  const params = [];
  if (from) { clauses.push('day >= ?'); params.push(from); }
  if (to) { clauses.push('day <= ?'); params.push(to); }
  if (mode === 'shadow') { clauses.push("question_type = 'shadow'"); }
  if (mode === 'quiz') { clauses.push("question_type LIKE 'quiz%'"); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const row = db().prepare(`
    SELECT COUNT(*) AS actions,
      SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN is_skipped = 1 THEN 1 ELSE 0 END) AS skipped,
      SUM(CASE WHEN question_type LIKE 'quiz%' THEN 1 ELSE 0 END) AS quiz_actions,
      SUM(CASE WHEN question_type LIKE 'quiz%' AND result = 'ok' THEN 1 ELSE 0 END) AS quiz_correct,
      AVG(CASE WHEN question_type = 'shadow' THEN hit_ratio END) AS shadow_avg
    FROM practice_records ${where}
  `).get(...params);

  const actions = row.actions || 0;
  const quizActions = row.quiz_actions || 0;
  const byType = db().prepare(`
    SELECT question_type AS type, COUNT(*) AS n,
      SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN is_skipped = 1 THEN 1 ELSE 0 END) AS skipped
    FROM practice_records ${where} GROUP BY question_type
  `).all(...params);

  return {
    actions,
    completed: row.completed || 0,
    skipped: row.skipped || 0,
    quizActions,
    quizCorrect: row.quiz_correct || 0,
    quizAccuracy: quizActions ? Math.round(((row.quiz_correct || 0) / quizActions) * 100) : null,
    shadowHitAvg: row.shadow_avg == null ? null : Number(Number(row.shadow_avg).toFixed(4)),
    byType,
  };
}

function exportPracticeCsv({ from = '', to = '', mode = '', limit = 2000 } = {}) {
  const clauses = [];
  const params = [];
  if (from) { clauses.push('day >= ?'); params.push(from); }
  if (to) { clauses.push('day <= ?'); params.push(to); }
  if (mode === 'shadow') clauses.push("question_type = 'shadow'");
  if (mode === 'quiz') clauses.push("question_type LIKE 'quiz%'");
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db().prepare(`
    SELECT day, question_type, card_id, result, is_completed, is_skipped, duration_ms, hit_ratio
    FROM practice_records ${where} ORDER BY created_at DESC LIMIT ?
  `).all(...params, Math.min(Math.max(Number(limit) || 2000, 1), 5000));

  const header = ['日期', '题型', '卡片目标', '结果', '是否完成', '是否跳过', '用时(ms)', '命中率'];
  const escape = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push([
      row.day, row.question_type, row.card_id, row.result,
      row.is_completed ? '是' : '否', row.is_skipped ? '是' : '否',
      row.duration_ms ?? '', row.hit_ratio == null ? '' : row.hit_ratio,
    ].map(escape).join(','));
  }
  return { csv: lines.join('\n'), rows: rows.length };
}

module.exports = {
  attach,
  openPracticeSession,
  getPracticeQuestion,
  submitPractice,
  skipPractice,
  closePractice,
  getPracticeStats,
  exportPracticeCsv,
  QUESTION_TYPES: types.QUESTION_TYPES,
};