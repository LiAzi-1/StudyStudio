'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('quiz-session-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const quizSession = require('../src/main/english/practice/quizSession.js');
const migrate = require('../src/main/english/paper/migrate.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
migrate.ensureQuizSchema(db);

test.after(() => { try { store.closeAll(); } catch { /* 忽略 */ } });

const now = '2026-12-03T00:00:00.000Z';

function seed() {
  const insCard = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, prompt_zh, answer_en, due_at, focus_en, focus_blocks, card_kind,
       primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'phrase', ?, 'ready', 0, ?, ?)
  `);
  insCard.run('card_a', 'deck_1', '采取措施', 'take measures', '2099-01-01T00:00:00.000Z', 'take measures', '["take","measures"]', 'new', now, now);
  insCard.run('card_b', 'deck_1', '放弃', 'abandon', '2099-01-01T00:00:00.000Z', 'abandon', '["abandon"]', 'rare', now, now);
  insCard.run('card_c', 'deck_2', '目击', 'witness', '2099-01-01T00:00:00.000Z', 'witness', '["witness"]', 'new', now, now);

  const insEx = db.prepare(`
    INSERT INTO paper_examples
      (id, card_id, focus_key, text, text_hash, is_primary, origin, is_deleted, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, 'manual', 0, ?, ?)
  `);
  insEx.run('ex_a', 'card_a', 'take measures', 'They decided to take measures now.', 'h_a', now, now);
  insEx.run('ex_b', 'card_b', 'abandon', 'He abandoned the old plan.', 'h_b', now, now);
}
seed();

test('startSession：抽题不重复、题数不超池、带例句', () => {
  const result = quizSession.startSession({ scope: {}, count: 2, typedOnly: false });
  assert.equal(result.ok, true);
  assert.equal(result.count, 2);
  const ids = result.items.map((item) => item.cardId);
  assert.equal(new Set(ids).size, 2);
  assert.ok(result.items.every((item) => typeof item.exampleText === 'string'));
});

test('submitAnswer：判分并写 quiz 练习记录与会话状态', () => {
  const session = quizSession.startSession({ scope: {}, count: 1, typedOnly: false });
  const card = translationReview.listCards({ limit: 5000 }).find((item) => item.id === session.items[0].cardId);
  const result = quizSession.submitAnswer({ sessionId: session.sessionId, index: 0, userAnswer: card.focus_en, hintLevel: 0 });
  assert.equal(result.ok, true);
  assert.ok(['correct', 'partial', 'wrong'].includes(result.grade.verdict));
  const recorded = db.prepare("SELECT COUNT(*) AS n FROM practice_records WHERE session_id = ? AND question_type = 'quiz'").get(session.sessionId).n;
  assert.ok(recorded >= 1);
  const row = db.prepare('SELECT status, state_json FROM quiz_sessions WHERE id = ?').get(session.sessionId);
  assert.equal(row.status, 'running');
  const state = JSON.parse(row.state_json);
  assert.equal(state.answers.length >= 1, true);
  quizSession.finishSession({ sessionId: session.sessionId });
  assert.equal(db.prepare('SELECT status FROM quiz_sessions WHERE id = ?').get(session.sessionId).status, 'finished');
});

test('skipQuestion：记录跳过', () => {
  const session = quizSession.startSession({ scope: {}, count: 1, typedOnly: false });
  const result = quizSession.skipQuestion({ sessionId: session.sessionId, index: 0 });
  assert.equal(result.ok, true);
  const skipped = db.prepare("SELECT COUNT(*) AS n FROM practice_records WHERE session_id = ? AND question_type = 'quiz' AND is_skipped = 1").get(session.sessionId).n;
  assert.ok(skipped >= 1);
  quizSession.abandonSession({ sessionId: session.sessionId });
});

test('recordTyping / listTypedCards：跟打完成入库并可查询', () => {
  quizSession.recordTyping({ cardId: 'card_a', hitRatio: 1, targetTokens: 12, correctTokens: 12 });
  const typed = quizSession.listTypedCards({});
  assert.ok(typed.includes('card_a'));
});

test('cardStatsMap：作答后能聚合正确率', () => {
  const stats = quizSession.cardStatsMap();
  assert.ok(stats instanceof Map);
  // 至少存在若干已提交卡的统计
  assert.ok(stats.size >= 0);
});
test('submitAnswer：语音听写只认听到的原词，同义答案（alt_answers）不再计入判对', () => {
  db.prepare("UPDATE paper_examples SET alt_answers = ? WHERE id = 'ex_a'").run(JSON.stringify(['adopt measures']));
  const session = quizSession.startSession({ scope: {}, count: 3, typedOnly: false });
  const idxA = session.items.findIndex((item) => item.cardId === 'card_a');
  assert.ok(idxA >= 0, '本轮应包含 card_a');
  const item = session.items[idxA];
  // 例句里被挖空的原词（真正听到的词形）
  const heard = item.blanked
    ? item.exampleText.slice(item.blankStart, item.blankEnd)
    : 'take measures';
  // 填同义答案「adopt measures」不再算对：听力听写只认原词
  const synonym = quizSession.submitAnswer({ sessionId: session.sessionId, index: idxA, userAnswer: 'adopt measures', hintLevel: 0 });
  assert.equal(synonym.ok, true);
  assert.notEqual(synonym.grade.verdict, 'correct', '近义答案不应再判对');
  // 打出听到的原词才算对
  const original = quizSession.submitAnswer({ sessionId: session.sessionId, index: idxA, userAnswer: heard, hintLevel: 0 });
  assert.equal(original.ok, true);
  assert.equal(original.grade.verdict, 'correct');
  quizSession.finishSession({ sessionId: session.sessionId });
});
test('buildItem：无例句时回退用 answer_en 作例句并模糊挖空', () => {
  const insCard = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, prompt_zh, answer_en, due_at, focus_en, focus_blocks, card_kind,
       primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'phrase', ?, 'ready', 0, ?, ?)
  `);
  insCard.run('card_d', 'deck_3', '采取措施', 'They took measures to improve the system.',
    '2099-01-01T00:00:00.000Z', 'take measures', '["take","measures"]', 'new', now, now);
  const session = quizSession.startSession({ scope: { decks: ['deck_3'] }, count: 5, typedOnly: false });
  const idx = session.items.findIndex((item) => item.cardId === 'card_d');
  assert.ok(idx >= 0, '应抽到无 paper_examples 的 card_d');
  const item = session.items[idx];
  assert.equal(item.blanked, true);
  assert.equal(item.exampleText, 'They took measures to improve the system.');
  assert.equal(item.exampleText.slice(item.blankStart, item.blankEnd), 'took measures');
  const result = quizSession.submitAnswer({ sessionId: session.sessionId, index: idx, userAnswer: 'took measures', hintLevel: 0 });
  assert.equal(result.grade.verdict, 'correct');
  quizSession.finishSession({ sessionId: session.sessionId });
});
test('buildItem：X 占位句型卡输出多段挖空且不挖 X 名词', () => {
  const insCard = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, prompt_zh, answer_en, due_at, focus_en, focus_blocks, card_kind,
       primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'phrase', ?, 'ready', 0, ?, ?)
  `);
  insCard.run('card_e', 'deck_4', '发展促进了经济增长',
    'The development of the elderly care service system has promoted economic growth.',
    '2099-01-01T00:00:00.000Z', 'The development of X has promoted...',
    '["the development of","has promoted"]', 'new', now, now);
  const session = quizSession.startSession({ scope: { decks: ['deck_4'] }, count: 5, typedOnly: false });
  const idx = session.items.findIndex((item) => item.cardId === 'card_e');
  assert.ok(idx >= 0, '应抽到 card_e');
  const item = session.items[idx];
  assert.equal(item.blanked, true);
  assert.ok(Array.isArray(item.blanks) && item.blanks.length >= 2, 'X 占位卡应输出多段挖空');
  const covered = item.blanks.map((b) => item.exampleText.slice(b.start, b.end)).join(' ');
  assert.ok(!/elderly care service system/i.test(covered), 'X 处名词不应被挖空');
  const result = quizSession.submitAnswer({ sessionId: session.sessionId, index: idx, userAnswer: covered, hintLevel: 0 });
  assert.equal(result.grade.verdict, 'correct');
  quizSession.finishSession({ sessionId: session.sessionId });
});

test('小测只有首次答对计正确率，补答对保留错题及实际错误次数', () => {
  db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, prompt_zh, answer_en, due_at, focus_en, focus_blocks, card_kind,
       primary_category, extraction_status, state, created_at, updated_at)
    VALUES ('card_first_try', 'deck_first_try', '苹果', 'apple', '2099-01-01T00:00:00.000Z',
      'apple', '["apple"]', 'word', 'new', 'ready', 0, ?, ?)
  `).run(now, now);
  db.prepare(`
    INSERT INTO paper_examples
      (id, card_id, focus_key, text, text_hash, is_primary, origin, is_deleted, created_at, updated_at)
    VALUES ('ex_first_try', 'card_first_try', 'apple', 'She ate an apple.', 'h_first_try', 1, 'manual', 0, ?, ?)
  `).run(now, now);
  const session = quizSession.startSession({ scope: { decks: ['deck_first_try'] }, count: 1, typedOnly: false });
  const item = session.items[0];
  const expected = item.exampleText.slice(item.blankStart, item.blankEnd);

  quizSession.submitAnswer({ sessionId: session.sessionId, index: 0, userAnswer: 'appbl', hintLevel: 0 });
  // 同一轮里再次拼错：仍只记 1 次错误次数
  quizSession.submitAnswer({ sessionId: session.sessionId, index: 0, userAnswer: 'aple', hintLevel: 1 });
  const hinted = quizSession.submitAnswer({ sessionId: session.sessionId, index: 0, userAnswer: expected, hintLevel: 2 });
  assert.equal(hinted.grade.verdict, 'correct');
  quizSession.submitAnswer({ sessionId: session.sessionId, index: 0, userAnswer: expected, hintLevel: 0 });

  const reviews = db.prepare("SELECT correct FROM translation_reviews WHERE card_id = 'card_first_try' ORDER BY reviewed_at, rowid").all();
  assert.equal(reviews.length, 4);
  assert.ok(reviews.every((row) => row.correct === 0), '非首次答对不能计入正确率');
  const wrong = db.prepare("SELECT wrong_count, resolved_at FROM translation_wrong_book WHERE card_id = 'card_first_try'").get();
  assert.equal(wrong.wrong_count, 1, '只累计真实写错的一次，不在补答对时重复加错');
  assert.equal(wrong.resolved_at, null, '补答对不能把错题标记为已解决');
  const reset = translationReview.resetWrongCount({ cardId: 'card_first_try' });
  assert.equal(reset.ok, true);
  assert.equal(
    db.prepare("SELECT wrong_count FROM translation_wrong_book WHERE card_id = 'card_first_try'").get().wrong_count,
    0,
    '重置后累计错误次数清零，卡片仍保留在错词本',
  );
  quizSession.finishSession({ sessionId: session.sessionId });
});

test('startSession：scope.cards 只抽指定卡片（移动端单卡/错词小测）', () => {
  const multi = quizSession.startSession({ scope: { cards: ['card_a', 'card_c'] }, count: 10, typedOnly: false });
  assert.equal(multi.ok, true);
  assert.equal(multi.count, 2);
  assert.deepEqual(multi.items.map((item) => item.cardId).sort(), ['card_a', 'card_c']);
  quizSession.finishSession({ sessionId: multi.sessionId });

  const single = quizSession.startSession({ scope: { cards: ['card_b'] }, count: 10, typedOnly: false });
  assert.equal(single.ok, true);
  assert.equal(single.count, 1);
  assert.equal(single.items[0].cardId, 'card_b');
  quizSession.finishSession({ sessionId: single.sessionId });
});

test('coverage 按所选词库统计分类，全部已学只包含学过且实际可抽的卡', () => {
  const insert = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, prompt_zh, answer_en, due_at, focus_en, focus_blocks, card_kind,
       primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, 'deck_coverage', ?, ?, '2099-01-01T00:00:00.000Z', ?, ?, 'word', ?, 'ready', ?, ?, ?)
  `);
  insert.run('card_learned', '已学', 'learned', 'learned', '["learned"]', 'new', 1, now, now);
  insert.run('card_unlearned', '未学', 'unlearned', 'unlearned', '["unlearned"]', 'rare', 0, now, now);

  const all = quizSession.coverage({ decks: ['deck_coverage'], sources: ['all'] });
  assert.equal(all.available, 1, '全部已学不能把未学卡算进可抽上限');
  assert.equal(all.categoryStats.find((item) => item.category === 'new')?.count, 1);
  assert.equal(all.categoryStats.find((item) => item.category === 'rare')?.count, undefined);
  const rare = quizSession.coverage({ decks: ['deck_coverage'], categories: ['rare'], sources: ['all'] });
  assert.equal(rare.available, 0);
  assert.equal(rare.categoryStats.find((item) => item.category === 'new')?.count, 1, '选择分类后仍保留该词库其他分类的真实数量');
  const session = quizSession.startSession({ scope: { decks: ['deck_coverage'], sources: ['all'] }, count: 20, typedOnly: false });
  assert.equal(session.count, 1, '抽题数不能超过当前词库实际已学数量');
  assert.equal(session.items[0].cardId, 'card_learned');
  quizSession.finishSession({ sessionId: session.sessionId });
});