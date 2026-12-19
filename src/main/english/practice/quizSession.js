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
const { filterCards, computeBlank, focusTarget, hasUsableExample } = require('./quizFilters.js');
const { matchExample } = require('./exampleMatch.js');
const { relateWords } = require('./wordFamily.js');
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
  // 跟打计数 +1：词库列表「次数」随之增长，学习队列只推还没跟打过的词
  try { translationReview.incrementTypingCount(id); } catch { /* 计数失败不影响跟打结果 */ }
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
  answer_en, prompt_zh, hint_zh, source_no, created_at, state, pron`;

function loadPool(scope = {}) {
  const clauses = ["COALESCE(deleted_at, '') = ''", 'COALESCE(legacy, 0) = 0', "COALESCE(mastered_at, '') = ''", "primary_category <> 'mastered'", 'COALESCE(is_extension, 0) = 0'];
  const params = [];
  const decks = Array.isArray(scope.decks) ? scope.decks.filter(Boolean) : [];
  if (decks.length) {
    // 多对多：所属（owner）或收录（import）该词的任一选中词库都纳入出题池
    clauses.push(`(deck_id IN (${decks.map(() => '?').join(',')}) OR EXISTS (SELECT 1 FROM translation_card_decks l WHERE l.card_id = translation_cards.id AND l.deck_id IN (${decks.map(() => '?').join(',')})))`);
    params.push(...decks, ...decks);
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

/**
 * 音标清洗：pron 可能含多个音标（空格分隔），取第一个；并去掉音标内部偶发的空格。
 * /weɪst/ /weɪst/            → /weɪst/
 * /ˌɒk.jəˈpeɪ.ʃ ə/ /ˌɑː…/    → /ˌɒk.jəˈpeɪ.ʃə/
 */
function normalizePron(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return '';
  const groups = text.match(/\/[^/]*\//g);
  if (groups && groups.length) {
    return `/${groups[0].replace(/\//g, '').replace(/\s+/g, '')}/`;
  }
  return text.replace(/\s+/g, '');
}

/** 词库内具有可用例句的卡片 id 集合（来源：paper_examples，排除选词填空选项表） */
function exampleCardIds() {
  const rows = db().prepare(`
    SELECT DISTINCT card_id, text FROM paper_examples
    WHERE is_deleted = 0 AND text IS NOT NULL AND text <> ''
  `).all();
  const set = new Set();
  for (const row of rows) {
    if (row && row.card_id && !detectWordBank(row.text)) set.add(String(row.card_id));
  }
  return set;
}

function cardHasExample(card, exSet) {
  if (exSet && exSet.has(String(card.id))) return true;
  return hasUsableExample(card);
}

/** 「全部已学」等口径：sources 含 'all' / 'typed' 时只统计已学（跟打过或复习过）的卡 */
function learnedRequired(scope) {
  const sources = Array.isArray(scope && scope.sources) ? scope.sources : [];
  return sources.includes('all') || sources.includes('typed');
}

function isLearned(card, typedSet) {
  return typedSet.has(card.id) || Number(card.state) > 0;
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
    pron: normalizePron(card.pron),
    promptZh: card.hint_zh || card.prompt_zh || '',
    focus: focusTarget(card),
    // 词组标记：让前端把小测词组按「整条默写」处理（可含空格、不锁字数），
    // 而不是像单词那样在例句里挖锚点逐格填。
    phrase: String(card.card_kind || '') === 'phrase' || String(card.primary_category || '') === 'phrase',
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
  const typed = new Set(listTypedCards({ all: true }));
  const exSet = exampleCardIds();
  // 词库范围内全量（忽略分类），用于 total / 例句统计 / 分类计数基数
  const rawAll = loadPool({ ...scope, categories: [] });
  const base = learnedRequired(scope) ? rawAll.filter((card) => isLearned(card, typed)) : rawAll;
  const withExample = base.filter((card) => cardHasExample(card, exSet)).length;
  const withoutExample = base.length - withExample;
  // 叠加分类/类型筛选后的实际可抽数量
  const eligible = filterCards(base, { categories: scope.categories, kinds: scope.kinds, sources: [] }, null);
  const counts = new Map();
  base.forEach((card) => {
    const key = card.primary_category || 'phrase';
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return {
    total: rawAll.length,
    available: eligible.length,
    withExample,
    withoutExample,
    categoryStats: Array.from(counts, ([category, count]) => ({ category, count })),
  };
}

function startSession({ scope = {}, count = 20, typedOnly = true } = {}) {
  const typed = new Set(listTypedCards({ all: true }));
  const exSet = exampleCardIds();
  // 词库范围内全量（分类交给 filterCards，避免主分类与多分类口径不一致）
  const raw = loadPool({ ...scope, categories: [] });
  const base = learnedRequired(scope) ? raw.filter((card) => isLearned(card, typed)) : raw;
  let pool = filterCards(base, { categories: scope.categories, kinds: scope.kinds, sources: [] }, null);
  // 小测只在句子语境里挖空：缺例句的卡不参与抽题；显式指定卡片（单卡/错词小测）不受该限制
  const explicitCards = Array.isArray(scope.cards) && scope.cards.length > 0;
  let withoutExample = 0;
  let usedFallbackPool = false;
  if (!explicitCards) {
    const withExamplePool = pool.filter((card) => cardHasExample(card, exSet));
    withoutExample = pool.length - withExamplePool.length;
    if (withExamplePool.length) {
      pool = withExamplePool;
    } else if (pool.length) {
      // 整批都没有例句：回退到全量池，避免「没有符合条件的词条」
      usedFallbackPool = true;
    }
  }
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
  return { ok: true, sessionId, count: items.length, items, withoutExample, usedFallbackPool };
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
    // 多空：按各空位在例句里的实际词形拼接（顺序与界面一致）
    expected = itemBlanks.map((b) => itemText.slice(b.start, b.end)).join(' ');
  } else if (item.blanked && itemText && Number.isFinite(itemStart) && Number.isFinite(itemEnd) && itemEnd > itemStart) {
    // 单空（含词组整条挖空）：判分预期就是例句被挖走的那段实际词形，
    // 与界面「在例句挖空处填空」一致，用户照着句子填即可。
    expected = itemText.slice(itemStart, itemEnd);
  } else {
    const blank = computeBlank(example, card);
    expected = blank.expected || focusTarget(card);
  }
  // 小测已接入语音听写：播的是例句里的实际词形，必须打出「听到的那个词」才算对。
  // 因此不再接受例句的「同义答案 / alt_answers」——换个近义词填进来算错，
  // 这正是练听力的本意（同义、近义表达只在卡片里作记忆参考，不参与小测判分）。
  const expectedAnswer = expected;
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

function shuffled(list) {
  const copy = Array.isArray(list) ? list.slice() : [];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** 中文释义精简：只取前两个义项，避免匹配选项里塞满整段词典释义 */
function briefZh(text, max = 34) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const parts = raw.split(/[,，;；、]/).map((s) => s.trim()).filter(Boolean).slice(0, 2).join('，');
  const base = parts || raw;
  return base.length > max ? `${base.slice(0, max)}…` : base;
}

/** 形近/同根易混候选池：整个词库里可作为干扰项的单字词条（带中英释义） */
function loadDistractorPool() {
  return db().prepare(`
    SELECT id, focus_en, hint_zh FROM translation_cards
    WHERE COALESCE(deleted_at, '') = '' AND COALESCE(legacy, 0) = 0 AND COALESCE(is_extension, 0) = 0
      AND COALESCE(focus_en, '') <> '' AND COALESCE(hint_zh, '') <> ''
  `).all().filter((row) => !/\s/.test(String(row.focus_en || '').trim()));
}

/**
 * 生词「中英匹配」测试：每题给一个中文/英文，选项里全部是形近易混词，避免一眼选出。
 * - 方向交替：en2zh（看英文选中文释义） / zh2en（看中文选英文单词）
 * - 干扰项用 relateWords 从全库挑「易混/同根」，不足再用同长度同首字母兜底
 */
function buildMatchRound({ scope = {}, count = 20 } = {}) {
  // 允许显式指定卡片集合（scope.cards）：两段式复习用选定的「阅读词汇」子集出匹配题；
  // 未指定时沿用 scope.categories（默认生词）。不再硬编码 new / 仅 state===0，
  // 这样到期但仍属生词分类的卡片也能进入匹配复习。
  const pool = loadPool(scope);
  const eligible = pool.filter((card) => String(card.focus_en || '').trim() && String(card.hint_zh || card.prompt_zh || '').trim());
  if (!eligible.length) return { ok: false, code: 'E-MATCH-001', message: '没有可测的生词' };
  const picked = shuffled(eligible).slice(0, Math.max(1, Number(count) || 20));
  const distractors = loadDistractorPool();

  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();

  const pickDistractors = (word, cardId, need, field) => {
    const scored = [];
    for (const row of distractors) {
      if (row.id === cardId) continue;
      const rel = relateWords(word, row.focus_en);
      if (!rel) continue;
      const relScore = rel === 'confusable' ? 3 : 2;
      scored.push({ row, relScore });
    }
    scored.sort((a, b) => b.relScore - a.relScore);
    const out = [];
    const seen = new Set();
    const target = field === 'hint_zh' ? clean(word) : '';
    void target;
    for (const { row } of scored) {
      const text = clean(row[field]);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push(text);
      if (out.length >= need) break;
    }
    return out;
  };

  const items = picked.map((card, i) => {
    const direction = i % 2 === 0 ? 'en2zh' : 'zh2en';
    const word = clean(card.focus_en);
    const zh = clean(card.hint_zh || card.prompt_zh);
    let prompt = '';
    let correct = '';
    let optionTexts = [];
    if (direction === 'en2zh') {
      prompt = word;
      correct = briefZh(zh);
      optionTexts = [correct, ...pickDistractors(word, card.id, 3, 'hint_zh').map((text) => briefZh(text))];
    } else {
      prompt = briefZh(zh);
      correct = word;
      optionTexts = [word, ...pickDistractors(word, card.id, 3, 'focus_en')];
    }
    // 去重（含正确答案）后打乱
    const uniq = [];
    const seen = new Set();
    for (const text of optionTexts) {
      if (!text || seen.has(text)) continue;
      seen.add(text);
      uniq.push(text);
    }
    const options = shuffled(uniq);
    return {
      cardId: card.id,
      direction,
      prompt,
      promptLabel: direction === 'en2zh' ? '选出正确的中文释义' : '选出正确的英文单词',
      options,
      answerText: correct,
      hintZh: zh,
      word,
    };
  }).filter((item) => item.options.length >= 2 && item.answerText);

  if (!items.length) return { ok: false, code: 'E-MATCH-002', message: '可用生词不足，无法生成匹配题' };
  return { ok: true, items };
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
  buildMatchRound,
  submitAnswer,
  skipQuestion,
  finishSession,
  abandonSession,
  resumeSession,
};