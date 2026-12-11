'use strict';
/**
 * 小测抽题池与会话生命周期回归。
 *
 * 背景（真实库 4403 张卡）：
 * - startSession 曾用 listCards({limit:5000})，但 listCards 硬上限 2000，
 *   后 2403 张卡永远进不了抽题池，提交时还会报「词条不存在」。
 * - 会话答完最后一题却没走 finish（关窗/崩溃）时，status 仍是 running，
 *   下次进小测直接停在「本轮小测完成」。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('quiz-pool-');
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
const TOTAL = 2100; // 刻意超过 listCards 的 2000 条上限

function seedCards() {
  const ins = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, source_no, prompt_zh, answer_en, due_at, focus_en, focus_blocks,
       card_kind, primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, 'deck_big', ?, ?, ?, '2099-01-01T00:00:00.000Z', ?, ?, 'word', 'new', 'ready', 0, ?, ?)
  `);
  const run = db.transaction(() => {
    for (let i = 1; i <= TOTAL; i += 1) {
      const word = `word${String(i).padStart(4, '0')}`;
      ins.run(`card_${String(i).padStart(4, '0')}`, i, `释义${i}`, word, word, JSON.stringify([word]), now, now);
    }
  });
  run();
}
seedCards();

test('抽题池不受 listCards 2000 条上限影响：2100 张卡都能抽到', () => {
  const result = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: TOTAL, typedOnly: false });
  assert.equal(result.ok, true);
  assert.equal(result.count, TOTAL, '应把 2100 张卡全部纳入抽题池');
  const ids = new Set(result.items.map((item) => item.cardId));
  assert.equal(ids.size, TOTAL);
  assert.ok(ids.has('card_2100'), '排在 2000 名之后的卡片也应能抽到');
  quizSession.abandonSession({ sessionId: result.sessionId });
});

test('排在 2000 名之后的卡片可以正常提交判分', () => {
  const session = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: TOTAL, typedOnly: false });
  const idx = session.items.findIndex((item) => item.cardId === 'card_2100');
  assert.ok(idx >= 0, '本轮应包含 card_2100');
  const result = quizSession.submitAnswer({
    sessionId: session.sessionId, index: idx, userAnswer: 'word2100', hintLevel: 0,
  });
  assert.equal(result.ok, true, '后段卡片提交不应报「词条不存在」');
  assert.notEqual(result.grade.verdict, '');
  quizSession.abandonSession({ sessionId: session.sessionId });
});

test('答完最后一题未 finish 时，resume 不再返回已完成的会话', () => {
  const session = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: 1, typedOnly: false });
  const cardId = session.items[0].cardId;
  const answer = db.prepare('SELECT focus_en FROM translation_cards WHERE id = ?').get(cardId).focus_en;
  const submitted = quizSession.submitAnswer({
    sessionId: session.sessionId, index: 0, userAnswer: answer, hintLevel: 0,
  });
  assert.equal(submitted.ok, true);
  // 模拟用户答完最后一题直接关窗：不调用 finishSession
  const resumed = quizSession.resumeSession();
  assert.equal(resumed.ok, true);
  assert.equal(resumed.session, null, '已答完的会话不应被当成「可继续」');
  const row = db.prepare('SELECT status, finished_at FROM quiz_sessions WHERE id = ?').get(session.sessionId);
  assert.equal(row.status, 'finished');
  assert.ok(row.finished_at, '补收尾时应写入 finished_at');
});

test('开始新小测会把旧的 running 会话标为 abandoned', () => {
  const first = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: 2, typedOnly: false });
  const second = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: 1, typedOnly: false });
  const oldRow = db.prepare('SELECT status FROM quiz_sessions WHERE id = ?').get(first.sessionId);
  assert.equal(oldRow.status, 'abandoned');
  const resumed = quizSession.resumeSession();
  assert.equal(resumed.session?.sessionId, second.sessionId, '应恢复最新一次未答完的会话');
  quizSession.abandonSession({ sessionId: second.sessionId });
});

test('范围无匹配词条时返回失败且不留下空会话', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM quiz_sessions').get().n;
  const result = quizSession.startSession({ scope: { decks: ['deck_missing'] }, count: 5, typedOnly: false });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-PRAC-005');
  const after = db.prepare('SELECT COUNT(*) AS n FROM quiz_sessions').get().n;
  assert.equal(after, before, '不应插入空会话');
});

test('小测队列带出音标，供题面展示', () => {
  db.prepare("UPDATE translation_cards SET pron = '/test/' WHERE deck_id = 'deck_big'").run();
  const result = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: 10, typedOnly: false });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 10);
  assert.ok(
    result.items.every((item) => item.pron === '/test/'),
    '每道题都应带出 pron，题面才能显示音标',
  );
  quizSession.abandonSession({ sessionId: result.sessionId });
});

test('没有音标的卡片 pron 为空字符串，题面不显示占位', () => {
  db.prepare("UPDATE translation_cards SET pron = '' WHERE deck_id = 'deck_big'").run();
  const result = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: 5, typedOnly: false });
  assert.equal(result.ok, true);
  assert.ok(result.items.every((item) => item.pron === ''), '缺音标时给空串，前端据此不渲染');
  quizSession.abandonSession({ sessionId: result.sessionId });
});

test('题面音标只取第一个（英式优先），并清掉音标内空格', () => {
  db.prepare("UPDATE translation_cards SET pron = '/weɪst/ /weɪst/' WHERE id = 'card_0001'").run();
  db.prepare("UPDATE translation_cards SET pron = '/ˌɒk.jəˈpeɪ.ʃ ə/ /ˌɑː.kjəˈpeɪ.ʃ ə/' WHERE id = 'card_0002'").run();
  const result = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: 2100, typedOnly: false });
  assert.equal(result.ok, true);
  const byId = new Map(result.items.map((item) => [item.cardId, item.pron]));
  assert.equal(byId.get('card_0001'), '/weɪst/');
  assert.equal(byId.get('card_0002'), '/ˌɒk.jəˈpeɪ.ʃə/', '音标内部空格应去掉');
  quizSession.abandonSession({ sessionId: result.sessionId });
});

test('缺例句的卡片不参与抽题：小测只在句子语境里挖空', () => {
  const ins = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, source_no, prompt_zh, answer_en, due_at, focus_en, focus_blocks,
       card_kind, primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, 'deck_mixed', ?, ?, ?, '2099-01-01T00:00:00.000Z', ?, ?, 'word', 'new', 'ready', 0, ?, ?)
  `);
  const rows = [
    // 有例句
    ['m_ex1', 1, '释义1', 'He could not resist the temptation to check his phone.', 'temptation'],
    ['m_ex2', 2, '释义2', 'The city decided to take measures against noise pollution.', 'measures'],
    // 没有例句（answer_en 就是词条本身）
    ['m_no1', 3, '释义3', 'temptation', 'temptation'],
    ['m_no2', 4, '释义4', 'mandatory', 'mandatory'],
    // 例句是两个词，词数不足
    ['m_no3', 5, '释义5', 'very loud', 'loud'],
  ];
  db.transaction(() => {
    rows.forEach(([id, no, hint, answer, focus]) => {
      ins.run(id, no, hint, answer, focus, JSON.stringify([focus]), now, now);
    });
  })();

  const coverage = quizSession.coverage({ decks: ['deck_mixed'] });
  assert.equal(coverage.total, 5);
  assert.equal(coverage.withExample, 2, '只有两句是真正的句子');
  assert.equal(coverage.withoutExample, 3);

  const session = quizSession.startSession({ scope: { decks: ['deck_mixed'] }, count: 5, typedOnly: false });
  assert.equal(session.ok, true);
  assert.equal(session.count, 2, '没有例句的三张不该进抽题池');
  assert.equal(session.withoutExample, 3);
  assert.equal(session.usedFallbackPool, false);
  assert.deepEqual(session.items.map((item) => item.cardId).sort(), ['m_ex1', 'm_ex2']);
  for (const item of session.items) {
    assert.equal(item.blanked, true, `${item.cardId} 应该能在例句里挖空`);
  }
  quizSession.abandonSession({ sessionId: session.sessionId });
});

test('整批都没有例句时回退到全量池，避免「没有符合条件的词条」', () => {
  // deck_big 的 2100 张卡 answer_en 全部等于 focus_en
  const session = quizSession.startSession({ scope: { decks: ['deck_big'] }, count: 5, typedOnly: false });
  assert.equal(session.ok, true);
  assert.equal(session.count, 5, '全都没有例句时仍然要能出题');
  assert.equal(session.usedFallbackPool, true);
  quizSession.abandonSession({ sessionId: session.sessionId });
});
