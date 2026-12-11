'use strict';
/**
 * 词条类型（card_kind）错标的回归：
 * - 历史批量导入把单词卡也写成 phrase，「仅单词」筛选几乎抽不到题；
 * - 自检报 E-CARD-001；
 * - 「修正词条类型」按 focus_en 形态回填，幂等，不动复习字段。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('card-kind-');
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
const doctor = require('../src/main/english/doctor.js');
const dataDir = require('../src/main/english/dataDir.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
dataDir.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
migrate.ensureQuizSchema(db);
doctor.attach({
  pluginDataStore: store,
  ensureSchema: (target) => translationReview.ensureSchema(target),
  bundledRoot: path.join(__dirname, 'fixtures'),
  getReadSource: () => translationReview.getReadSource(),
});

test.after(() => { try { store.closeAll(); } catch { /* 忽略 */ } });

const now = '2026-12-03T00:00:00.000Z';
const DECK = 'deck_kind';

// 全部故意写成 card_kind='phrase'，模拟真实库 4394/4398 的脏数据形态
const CARDS = [
  { id: 'c_word_1', focus: 'soundtrack', kind: 'phrase', expect: 'word' },
  { id: 'c_word_2', focus: 'inducing', kind: 'phrase', expect: 'word' },
  { id: 'c_word_3', focus: 'slept', kind: 'phrase', expect: 'word' },
  { id: 'c_word_4', focus: 'alleviate', kind: 'phrase', expect: 'word' },
  { id: 'c_phrase_1', focus: 'take measures', kind: 'phrase', expect: 'phrase' },
  { id: 'c_phrase_2', focus: 'turn down', kind: 'phrase', expect: 'phrase' },
  { id: 'c_pattern_1', focus: 'X features...', kind: 'phrase', expect: 'phrase' },
  { id: 'c_pattern_2', focus: 'symbolize...', kind: 'phrase', expect: 'phrase' },
  // 反向脏数据：词组被标成 word，也要被纠正
  { id: 'c_rev_1', focus: 'place a high priority on...', kind: 'word', expect: 'phrase' },
];

function seed() {
  db.prepare(`INSERT INTO translation_decks (id, name, subject, created_at, updated_at) VALUES (?, '类型测试', '英语', ?, ?)`)
    .run(DECK, now, now);
  const ins = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, source_no, prompt_zh, answer_en, due_at, focus_en, focus_blocks,
       card_kind, primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, '2099-01-01T00:00:00.000Z', ?, ?, ?, 'new', 'ready', 0, ?, ?)
  `);
  db.transaction(() => {
    CARDS.forEach((card, i) => {
      ins.run(card.id, DECK, i + 1, `释义${i + 1}`, card.focus, card.focus, JSON.stringify([card.focus]), card.kind, now, now);
    });
  })();
}

function kindOf(id) {
  return db.prepare('SELECT card_kind FROM translation_cards WHERE id = ?').get(id)?.card_kind;
}

function kindItem(check) {
  return (check.items || []).find((item) => item.code === 'E-CARD-001') || null;
}

test('自检能发现 card_kind 与词条形态不一致', () => {
  seed();
  const check = doctor.selfCheck();
  const item = kindItem(check);
  assert.ok(item, '应报 E-CARD-001');
  assert.equal(item.severity, 'degraded');
  assert.ok(item.actions.includes('fixCardKind'), '应提供一键修正动作');
  // 9 张卡里 5 张与形态不符：4 张单词被标 phrase + 1 张词组被标 word
  assert.match(item.detail, /5 张卡/);
});

test('「仅单词」筛选在脏数据下也能抽到单词卡', () => {
  // 修复前：card_kind 全是 phrase，但判定已按 focus_en 形态走
  const result = quizSession.startSession({
    scope: { decks: [DECK], kinds: ['word'] }, count: 10, typedOnly: false,
  });
  assert.equal(result.ok, true);
  const ids = result.items.map((item) => item.cardId).sort();
  assert.deepEqual(ids, ['c_word_1', 'c_word_2', 'c_word_3', 'c_word_4']);
  quizSession.abandonSession({ sessionId: result.sessionId });
});

test('「仅词组」筛选排除单词卡', () => {
  const result = quizSession.startSession({
    scope: { decks: [DECK], kinds: ['phrase'] }, count: 10, typedOnly: false,
  });
  assert.equal(result.ok, true);
  const ids = result.items.map((item) => item.cardId).sort();
  assert.deepEqual(ids, ['c_pattern_1', 'c_pattern_2', 'c_phrase_1', 'c_phrase_2', 'c_rev_1']);
  quizSession.abandonSession({ sessionId: result.sessionId });
});

test('fixCardKind 按形态回填且不动复习字段', () => {
  const before = db.prepare('SELECT id, state, due_at, stability, difficulty, reps FROM translation_cards ORDER BY id').all();

  const result = doctor.fixCardKind();
  assert.equal(result.success, true);
  assert.equal(result.repaired, 5);

  for (const card of CARDS) {
    assert.equal(kindOf(card.id), card.expect, `${card.focus} 应为 ${card.expect}`);
  }

  const after = db.prepare('SELECT id, state, due_at, stability, difficulty, reps FROM translation_cards ORDER BY id').all();
  assert.deepEqual(after, before, '复习调度字段不应被改动');
});

test('修复后自检不再报 E-CARD-001，且重复执行幂等', () => {
  const check = doctor.selfCheck();
  assert.equal(kindItem(check), null);

  const again = doctor.fixCardKind();
  assert.equal(again.success, true);
  assert.equal(again.repaired, 0, '第二次执行不应再改动任何行');
});
