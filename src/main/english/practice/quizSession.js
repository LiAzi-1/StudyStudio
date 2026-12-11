'use strict';
/**
 * 小测会话与抽题（P3 后端核心，文件名 quizSession 以区别自测题生成器 quiz.js）。
 * - 跟打完成/跳过落 practice_records（不写 FSRS）
 * - 抽题：按范围过滤 + 正确率加权无放回 + 每词条随机一条有效例句
 * - 作答：复用 translationReview.submitReview 判分与 FSRS，题目本身不下发答案
 */

const crypto = require('crypto');
const translationReview = require('../../translationReview.js');
const migrate = require('../paper/migrate.js');
const { cardWeight, weightedSampleWithoutReplacement } = require('./quizPlan.js');
const { filterCards, computeBlank, focusTarget } = require('./quizFilters.js');
const { matchExample } = require('./exampleMatch.js');
const { detectWordBank } = require('../paper/wordBank.js');

const TYPING_QUESTION = 'typing';
const QUIZ_QUESTION = 'quiz';
const DEFAULT_TYPED_WINDOW_MS = 24 * 60 * 60 * 1000;

function nowIso() { return new Date().toISOString(); }
function dayKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function makeId(prefix) { return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`; }

function db() {
  const target = translationReview.getPracticeDb();
  if (!target) throw new Error('英语学习插件数据目录不可用');
  translationReview.ensureSchema(target);
  migrate.ensureQuizSchema(target);
  return target;
}

function recordTyping({ cardId = '', sessionId = '', hitRatio = 0, targetTokens = null, correctTokens = null, durationMs = 0 } = {}) {
  const id = String(cardId || '').trim();
  if (!id) return { ok: false, code: 'E-QUIZ-401', message: '缺少卡片' };
  const ratio = Math.min(1, Math.max(0, Number(hitRatio) || 0));
  const result = ratio >= 0.9999 ? 'pass' : (ratio >= 0.5 ? 'partial' : 'fail');
  db().prepare(`
    INSERT INTO practice_records (id, session_id, card_id, question_type, day, result, is_completed,
      is_skipped, action_count, fsrs_applied, hit_ratio, target_tokens, correct_tokens, duration_ms, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, 0, ?, ?, ?, ?, ?)
  `).run(makeId('pr'), String(sessionId || ''), id, TYPING_QUESTION, dayKey(), result,
    ratio >= 0.9999 ? 1 : 0, ratio, targetTokens, correctTokens, Math.max(0, Number(durationMs) || 0), nowIso());
  return { ok: true, result, hitRatio: ratio };
}

function listTypedCards({ sinceMs = DEFAULT_TYPED_WINDOW_MS, all = false } = {}) {
  const since = all ? '' : new Date(Date.now() - Math.max(0, Number(sinceMs) || DEFAULT_TYPED_WINDOW_MS)).toISOString();
  const rows = db().prepare(`
    SELECT DISTINCT card_id AS id FROM practice_records
    WHERE question_type = ? AND is_completed = 1 AND is_skipped = 0 AND (? = '' OR created_at >= ?)
  `).all(TYPING_QUESTION, since, since);
  return rows.map((row) => row.id);
}

function cardStatsMap() {
  const rows = db().prepare(`
    SELECT card_id AS cardId, COUNT(*) AS attempts,
      SUM(CASE WHEN COALESCE(score, 0) >= 0.9999 THEN 1 ELSE 0 END) AS correct
    FROM translation_reviews
    WHERE question_type IN ('write', 'spell', 'quiz')
    GROUP BY card_id
  `).all();
  const map = new Map();
  for (const row of rows) map.set(row.cardId, { attempts: row.attempts, correct: row.correct });
  return map;
}

function randomExample(cardId) {
  const rows = db().prepare(`
    SELECT * FROM paper_examples
    WHERE card_id = ? AND is_deleted = 0 AND text IS NOT NULL AND text <> ''
  `).all(String(cardId || ''));
  // 选词填空的选项表（A)xxx B)xxx…）曾被误存为例句，不能当题面用
  const usable = rows.filter((row) => !detectWordBank(row.text));
  if (!usable.length) return null;
  return usable[Math.floor(Math.random() * usable.length)];
}

/** 抽题池只取必要列，避免 listCards 的 2000 条上限把大词库后半截截掉 */
const POOL_COLUMNS = `id, deck_id, primary_category, card_kind, focus_en, focus_blocks,
  answer_en, prompt_zh, hint_zh, source_no, created_at, state`;

function loadPool(scope = {}) {
  const clauses = ["COALESCE(deleted_at, '') = ''", 'COALESCE(legacy, 0) = 0'];
  const params = [];
  const decks = Array.isArray(scope.decks) ? scope.decks.filter(Boolean) : [];
  if (decks.length) {
    clauses.push(`deck_id IN (${decks.map(() => '?').join(',')})`);
    params.push(...decks);
  }
  const categories = Array.isArray(scope.categories) ? scope.categories.filter(Boolean) : [];
  if (categories.length) {
    clauses.push(`primary_category IN (${categories.map(() => '?').join(',')})`);
    params.push(...categories);
  }
  // 显式指定卡片 id（移动端「单卡小测」「错词小测」）：仅按 id 圈定，桌上组题不使用该字段
  const cardIds = Array.isArray(scope.cards) ? scope.cards.map(String).filter(Boolean) : [];
  if (cardIds.length) {
    clauses.push(`id IN (${cardIds.map(() => '?').join(',')})`);
    params.push(...cardIds);
  }
  const sources = new Set(Array.isArray(scope.sources) ? scope.sources : []);
  // 'all' 表示全部可出题词条；不再用 FSRS 的 state<>0 限制（观看跟打只记 practice_records、不写 state）
  void sources;
  return db().prepare(`
    SELECT ${POOL_COLUMNS} FROM translation_cards
    WHERE ${clauses.join(' AND ')}
    ORDER BY deck_id, source_no, created_at
  `).all(...params);
}

function loadCard(cardId) {
  const row = db().prepare(`
    SELECT ${POOL_COLUMNS} FROM translation_cards
    WHERE id = ? AND COALESCE(deleted_at, '') = ''
  `).get(String(cardId || ''));
  return row || null;
}

function focusBlocksOf(card) {
  try {
    const blocks = Array.isArray(card.focus_blocks) ? card.focus_blocks : JSON.parse(card.focus_blocks || '[]');
    return (Array.isArray(blocks) ? blocks : []).map(String).filter(Boolean);
  } catch { return []; }
}

function spanOfAnchors(anchors) {
  const spans = (Array.isArray(anchors) ? anchors : [])
    .filter((anchor) => Number.isFinite(anchor && anchor.start) && Number.isFinite(anchor && anchor.end) && anchor.end > anchor.start);
  if (!spans.length) return null;
  return {
    start: Math.min(...spans.map((anchor) => anchor.start)),
    end: Math.max(...spans.map((anchor) => anchor.end)),
  };
}

const PLACEHOLDER_RE = /(^|\s)(?:x|y|\+\s?(?:noun|n|v|adj|adv|sb|sth)|\.{2,}|…)(?=\s|$)/i;
function hasPlaceholderFocus(card) {
  return PLACEHOLDER_RE.test(String((card && card.focus_en) || ''));
}

function buildItem(card) {
  const realExample = randomExample(card.id);
  const focusEn = card.focus_en || '';
  const focusBlocks = focusBlocksOf(card);
  let text = '';
  let blankStart = 0;
  let blankEnd = 0;
  let translation = '';
  let exampleId = '';
  let blanked = false;
  let anchorList = [];

  if (realExample && String(realExample.text || '').trim()) {
    text = String(realExample.text);
    translation = realExample.translation || '';
    exampleId = realExample.id;
    const blank = computeBlank(realExample, card);
    if (blank.blanked) {
      blankStart = blank.blankStart;
      blankEnd = blank.blankEnd;
      blanked = true;
    } else {
      const matched = matchExample({ focusEn, focusBlocks, exampleEn: text });
      const span = spanOfAnchors(matched.ok ? matched.anchors : null);
      if (span) {
        blankStart = span.start;
        blankEnd = span.end;
        blanked = true;
        anchorList = matched.anchors;
      }
    }
  }

  if (!blanked) {
    const answer = String(card.answer_en || '').trim();
    if (answer) {
      const matched = matchExample({ focusEn, focusBlocks, exampleEn: answer });
      const span = (matched.ok && matched.ratio >= 0.5) ? spanOfAnchors(matched.anchors) : null;
      if (span) {
        text = answer;
        translation = card.prompt_zh || card.hint_zh || '';
        blankStart = span.start;
        blankEnd = span.end;
        exampleId = '';
        blanked = true;
        anchorList = matched.anchors;
      } else {
        const blank = computeBlank({ text: answer }, card);
        if (blank.blanked) {
          text = answer;
          translation = card.prompt_zh || card.hint_zh || '';
          blankStart = blank.blankStart;
          blankEnd = blank.blankEnd;
          exampleId = '';
          blanked = true;
        }
      }
    }
  }

  let blanks = [];
  if (blanked) {
    const multi = (anchorList || [])
      .filter((anchor) => Number.isFinite(anchor && anchor.start) && Number.isFinite(anchor && anchor.end) && anchor.end > anchor.start)
      .map((anchor) => ({ start: anchor.start, end: anchor.end }))
      .sort((left, right) => left.start - right.start);
    if (hasPlaceholderFocus(card) && multi.length > 1) {
      blanks = multi;
    } else {
      blanks = [{ start: blankStart, end: blankEnd }];
    }
  }

  return {
    cardId: card.id,
    promptZh: card.hint_zh || card.prompt_zh || '',
    focus: focusTarget(card),
    exampleId,
    exampleText: blanked ? text : '',
    exampleZh: translation || card.prompt_zh || '',
    blankStart,
    blankEnd,
    blanked,
    blanks,
  };
}

// 设置页实时题量与分类：分类数量按当前词库/词性统计，可抽数量再叠加分类筛选。
function coverage(scope = {}) {
  const raw = loadPool({ ...scope, categories: [] });
  const categoryPool = filterCards(raw, { ...scope, categories: [] }, null);
  const typed = new Set(listTypedCards({ all: true }));
  const eligible = filterCards(raw, scope, typed);
  const counts = new Map();
  categoryPool.forEach((card) => {
    const key = card.primary_category || 'phrase';
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return {
    total: eligible.length,
    available: eligible.length,
    withExample: eligible.length,
    withoutExample: 0,
    categoryStats: Array.from(counts, ([category, count]) => ({ category, count })),
  };
}

function startSession({ scope = {}, count = 20, typedOnly = true } = {}) {
  const raw = loadPool(scope);
  const typed = new Set(listTypedCards({ all: true }));
  let pool = filterCards(raw, scope, typed);
  if (!pool.length) pool = filterCards(raw, scope, null);
  if (!pool.length) return { ok: false, code: 'E-PRAC-005', message: '没有符合条件的词条' };
  const stats = cardStatsMap();
  const weightOf = (card) => {
    const item = stats.get(card.id) || { attempts: 0, correct: 0 };
    return cardWeight(item.attempts, item.correct);
  };
  const wanted = Math.min(Math.max(1, Number(count) || 20), pool.length);
  const picked = weightedSampleWithoutReplacement(pool, wanted, weightOf, Math.random);
  const items = picked.map(buildItem);
  const sessionId = makeId('quiz');
  const state = { index: 0, answers: [], items };
  // 用户主动开新小测，旧会话不再可续；与 practiceService 的收尾方式保持一致
  db().prepare("UPDATE quiz_sessions SET status = 'abandoned', finished_at = ?, updated_at = ? WHERE status = 'running'")
    .run(nowIso(), nowIso());
  db().prepare(`
    INSERT INTO quiz_sessions (id, scope_json, requested_count, actual_count, status, state_json, started_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)
  `).run(sessionId, JSON.stringify(scope), Number(count) || 0, items.length, JSON.stringify(state), nowIso(), nowIso(), nowIso());
  return { ok: true, sessionId, count: items.length, items };
}

function loadSession(sessionId) {
  const row = db().prepare('SELECT * FROM quiz_sessions WHERE id = ?').get(String(sessionId || ''));
  if (!row) return null;
  let state = { index: 0, answers: [], items: [] };
  try { state = JSON.parse(row.state_json || '{}'); } catch { /* 用默认 */ }
  return { row, state };
}

function saveSession(sessionId, state) {
  db().prepare('UPDATE quiz_sessions SET state_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(state), nowIso(), String(sessionId));
}

function submitAnswer({ sessionId = '', index = null, userAnswer = '', hintLevel = 0, durationMs = 0 } = {}) {
  const loaded = loadSession(sessionId);
  if (!loaded) return { ok: false, code: 'E-QUIZ-404', message: '小测会话不存在' };
  if (loaded.row.status !== 'running') return { ok: false, code: 'E-QUIZ-407', message: '会话已结束' };
  const items = Array.isArray(loaded.state.items) ? loaded.state.items : [];
  const idx = Number.isInteger(index) ? index : (Number(loaded.state.index) || 0);
  const item = items[idx];
  if (!item) return { ok: false, code: 'E-QUIZ-405', message: '题目越界' };
  const card = loadCard(item.cardId);
  if (!card) return { ok: false, code: 'E-QUIZ-406', message: '词条不存在' };
  const example = item.exampleId ? db().prepare('SELECT * FROM paper_examples WHERE id = ?').get(item.exampleId) : null;
  const itemText = String(item.exampleText || '');
  const itemStart = Number(item.blankStart);
  const itemEnd = Number(item.blankEnd);
  let expected;
  const itemBlanks = Array.isArray(item.blanks)
    ? item.blanks.filter((b) => Number.isFinite(b && b.start) && Number.isFinite(b && b.end) && b.end > b.start)
    : [];
  if (item.blanked && itemText && itemBlanks.length > 1) {
    expected = itemBlanks.map((b) => itemText.slice(b.start, b.end)).join(' ');
  } else if (item.blanked && itemText && Number.isFinite(itemStart) && Number.isFinite(itemEnd) && itemEnd > itemStart) {
    expected = itemText.slice(itemStart, itemEnd);
  } else {
    const blank = computeBlank(example, card);
    expected = blank.expected || focusTarget(card);
  }
  const altAnswers = (() => {
    try {
      const raw = JSON.parse((example && example.alt_answers) || '[]');
      return Array.isArray(raw) ? raw.map((item) => String(item || '').trim()).filter(Boolean) : [];
    } catch { return []; }
  })();
  const normalizeAnswer = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const altMatch = altAnswers.find((alt) => normalizeAnswer(alt) === normalizeAnswer(userAnswer));
  const expectedAnswer = altMatch || expected;
  // 本轮首次作答才允许计入正确率；之后即使无提示拼对，也只完成本题，不洗白错题。
  const attempts = loaded.state.attempts || {};
  const previous = attempts[idx] || { count: loaded.state.answers?.[idx] ? 1 : 0, wrong: 0, hintUsed: false };
  const firstTry = previous.count === 0 && !previous.hintUsed && Number(hintLevel) === 0;
  const result = translationReview.submitReview({
    cardId: card.id,
    userAnswer,
    expectedAnswer,
    questionType: 'write',
    singleStage: true,
    firstTry,
    hintLevel,
    hintCount: hintLevel > 0 ? 1 : 0,
    durationMs,
    // 同一道题在本轮小测里只记 1 次错误：首次拼错才累加错词本次数
    countWrong: previous.wrong === 0,
  });
  const grade = (result && result.grade) || {};
  const verdict = grade.verdict || '';
  const score = Number(grade.score) || 0;
  db().prepare(`
    INSERT INTO practice_records (id, session_id, card_id, question_type, day, result, is_completed,
      is_skipped, action_count, fsrs_applied, hit_ratio, duration_ms, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1, 0, ?, ?, ?)
  `).run(makeId('pr'), String(sessionId), card.id, QUIZ_QUESTION, dayKey(), verdict, score,
    Math.max(0, Number(durationMs) || 0), nowIso());
  loaded.state.answers = Array.isArray(loaded.state.answers) ? loaded.state.answers : [];
  loaded.state.answers[idx] = { cardId: card.id, verdict, score };
  attempts[idx] = {
    count: previous.count + 1,
    wrong: previous.wrong + (verdict === 'correct' ? 0 : 1),
    hintUsed: previous.hintUsed || Number(hintLevel) > 0,
  };
  loaded.state.attempts = attempts;
  loaded.state.index = Math.min(items.length, idx + 1);
  saveSession(sessionId, loaded.state);
  return { ok: true, index: idx, result, grade: { verdict, score } };
}

function skipQuestion({ sessionId = '', index = null } = {}) {
  const loaded = loadSession(sessionId);
  if (!loaded) return { ok: false, code: 'E-QUIZ-404', message: '小测会话不存在' };
  const items = Array.isArray(loaded.state.items) ? loaded.state.items : [];
  const idx = Number.isInteger(index) ? index : (Number(loaded.state.index) || 0);
  const item = items[idx];
  if (!item) return { ok: false, code: 'E-QUIZ-405', message: '题目越界' };
  db().prepare(`
    INSERT INTO practice_records (id, session_id, card_id, question_type, day, result, is_completed,
      is_skipped, action_count, fsrs_applied, created_at)
    VALUES (?, ?, ?, ?, ?, 'skip', 0, 1, 1, 0, ?)
  `).run(makeId('pr'), String(sessionId), item.cardId, QUIZ_QUESTION, dayKey(), nowIso());
  loaded.state.index = Math.min(items.length, idx + 1);
  saveSession(sessionId, loaded.state);
  return { ok: true, index: idx };
}

function finishSession({ sessionId = '' } = {}) {
  const loaded = loadSession(sessionId);
  if (!loaded) return { ok: false, code: 'E-QUIZ-404', message: '小测会话不存在' };
  db().prepare("UPDATE quiz_sessions SET status = 'finished', finished_at = ?, updated_at = ? WHERE id = ?")
    .run(nowIso(), nowIso(), String(sessionId));
  return { ok: true };
}

function abandonSession({ sessionId = '' } = {}) {
  const loaded = loadSession(sessionId);
  if (!loaded) return { ok: false, code: 'E-QUIZ-404', message: '小测会话不存在' };
  db().prepare("UPDATE quiz_sessions SET status = 'abandoned', finished_at = ?, updated_at = ? WHERE id = ?")
    .run(nowIso(), nowIso(), String(sessionId));
  return { ok: true };
}

function resumeSession() {
  const rows = db().prepare("SELECT * FROM quiz_sessions WHERE status = 'running' ORDER BY started_at DESC").all();
  for (const row of rows) {
    let state = { index: 0, answers: [], items: [] };
    try { state = JSON.parse(row.state_json || '{}'); } catch { /* 默认 */ }
    const items = Array.isArray(state.items) ? state.items : [];
    const index = Number(state.index) || 0;
    // 已答完但没走 finish（关窗/崩溃）：补收尾，避免下次进小测停在「本轮小测完成」
    if (!items.length || index >= items.length) {
      db().prepare("UPDATE quiz_sessions SET status = 'finished', finished_at = COALESCE(finished_at, ?), updated_at = ? WHERE id = ?")
        .run(nowIso(), nowIso(), row.id);
      continue;
    }
    return {
      ok: true,
      session: {
        sessionId: row.id,
        status: row.status,
        requestedCount: row.requested_count,
        actualCount: row.actual_count,
        startedAt: row.started_at,
        index,
        items,
      },
    };
  }
  return { ok: true, session: null };
}

module.exports = {
  TYPING_QUESTION,
  QUIZ_QUESTION,
  filterCards,
  computeBlank,
  focusTarget,
  recordTyping,
  listTypedCards,
  cardStatsMap,
  coverage,
  startSession,
  submitAnswer,
  skipQuestion,
  finishSession,
  abandonSession,
  resumeSession,
};