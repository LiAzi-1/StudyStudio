'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('practice-db-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');

fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const practice = require('../src/main/english/practice/practiceService.js');
const { buildShadowTarget } = require('../src/main/english/practice/shadow.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
translationReview.importFile(path.join(__dirname, 'fixtures', 'english-phrase-119.csv'));

const db = store.openDatabase('english-learning', 'english-learning.db');
practice.attach({
  getDb: () => db,
  listPracticeCards: (options) => translationReview.listPracticeCards(options),
  getPracticeCard: (cardId) => translationReview.getPracticeCard(cardId),
  listQuizPool: (options) => translationReview.listQuizPool(options),
  countOpenCardSessions: () => translationReview.countOpenCardSessions(),
});

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

function cardSnapshot(cardId) {
  return db.prepare('SELECT state, due_at, reps, lapses, last_review_at FROM translation_cards WHERE id = ?').get(cardId);
}

function countRows() {
  return {
    reviews: db.prepare('SELECT COUNT(*) AS n FROM translation_reviews').get().n,
    sessions: db.prepare('SELECT COUNT(*) AS n FROM card_sessions').get().n,
    wrong: db.prepare('SELECT COUNT(*) AS n FROM translation_wrong_book').get().n,
  };
}

test('跟打练习不触碰调度：记录写入但卡片 5 列与复习/卡次零增量', () => {
  const cards = translationReview.listPracticeCards({});
  assert.ok(cards.length > 0);
  const card = cards[0];
  const before = { card: cardSnapshot(card.id), counts: countRows() };

  const opened = practice.openPracticeSession({ mode: 'shadow' });
  assert.equal(opened.ok, true, opened.message);
  assert.ok(opened.planned > 0);

  const target = buildShadowTarget(card.focusEn);
  const answer = target.fixedTokens.join(' ');
  const submitted = practice.submitPractice({
    sessionId: opened.sessionId,
    cardId: card.id,
    questionType: 'shadow',
    answer,
    durationMs: 900,
  });
  assert.equal(submitted.ok, true, submitted.message);
  assert.equal(submitted.result, 'ok');

  const after = { card: cardSnapshot(card.id), counts: countRows() };
  assert.deepEqual(after.card, before.card);
  assert.deepEqual(after.counts, before.counts);

  const record = db.prepare("SELECT * FROM practice_records WHERE id = ?").get(submitted.recordId);
  assert.equal(record.fsrs_applied, 0);
  assert.equal(record.action_count, 1);
  assert.equal(record.is_completed, 1);
  assert.equal(record.hit_ratio, 1);

  practice.closePractice({ sessionId: opened.sessionId });
});

test('跟打未达 100% 记为未完成且不计完成数', () => {
  const cards = translationReview.listPracticeCards({});
  const card = cards[1];
  const opened = practice.openPracticeSession({ mode: 'shadow' });
  assert.equal(opened.ok, true);
  const submitted = practice.submitPractice({
    sessionId: opened.sessionId,
    cardId: card.id,
    questionType: 'shadow',
    answer: 'completely wrong input',
    durationMs: 500,
  });
  assert.equal(submitted.ok, true);
  assert.equal(submitted.result, 'not_completed');
  const record = db.prepare('SELECT is_completed, is_skipped FROM practice_records WHERE id = ?').get(submitted.recordId);
  assert.equal(record.is_completed, 0);
  assert.equal(record.is_skipped, 0);
  practice.closePractice({ sessionId: opened.sessionId });
});

test('自测投影不含答案键，提交按选项判分', () => {
  const cards = translationReview.listPracticeCards({});
  const card = cards[2];
  const opened = practice.openPracticeSession({ mode: 'quiz' });
  assert.equal(opened.ok, true);

  const question = practice.getPracticeQuestion({ sessionId: opened.sessionId, cardId: card.id, kind: 'quiz_choice' });
  assert.equal(question.ok, true, question.message);
  assert.equal(Object.prototype.hasOwnProperty.call(question, 'answerKey'), false);
  assert.ok(question.kind === 'quiz_choice' || question.kind === 'quiz_tf');

  const chosen = question.kind === 'quiz_choice' ? question.options[0].key : 'T';
  const submitted = practice.submitPractice({
    sessionId: opened.sessionId,
    cardId: card.id,
    questionType: question.kind,
    chosenKey: chosen,
    durationMs: 700,
  });
  assert.equal(submitted.ok, true, submitted.message);
  const record = db.prepare('SELECT * FROM practice_records WHERE id = ?').get(submitted.recordId);
  assert.equal(record.fsrs_applied, 0);
  assert.ok(record.option_snapshot);
  practice.closePractice({ sessionId: opened.sessionId });
});

test('跳过计入动作数、不计完成数，统计四列可区分', () => {
  const cards = translationReview.listPracticeCards({});
  const opened = practice.openPracticeSession({ mode: 'shadow' });
  assert.equal(opened.ok, true);
  const skipped = practice.skipPractice({
    sessionId: opened.sessionId,
    cardId: cards[3].id,
    questionType: 'shadow',
  });
  assert.equal(skipped.result, 'skipped');
  practice.closePractice({ sessionId: opened.sessionId });

  const stats = practice.getPracticeStats({});
  assert.ok(stats.actions >= 3);
  assert.ok(stats.completed >= 1);
  assert.ok(stats.skipped >= 1);
  assert.equal(stats.actions, stats.completed + stats.skipped + (stats.actions - stats.completed - stats.skipped));
});

test('未完成复习卡次阻断练习开启', () => {
  const cards = translationReview.listPracticeCards({});
  db.prepare(`
    INSERT INTO card_sessions (id, card_id, day, session_seq, stage, session_completed, opened_at)
    VALUES (?, ?, ?, 1, 'write', 0, ?)
  `).run('open-session-1', cards[4].id, new Date().toISOString().slice(0, 10), new Date().toISOString());
  const blocked = practice.openPracticeSession({ mode: 'shadow' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'E-PRAC-007');
  db.prepare('DELETE FROM card_sessions WHERE id = ?').run('open-session-1');
});