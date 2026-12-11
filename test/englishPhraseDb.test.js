'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('phrase-db-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');

fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

test('迁移落地 v4（user_version=4）且二次初始化幂等', () => {
  const first = translationReview.initPluginData();
  assert.equal(first.ok, true, first.reason);
  const db = store.openDatabase('english-learning', 'english-learning.db');
  assert.equal(Number(db.pragma('user_version', { simple: true })), 4);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
  for (const name of [
    'card_sessions', 'card_candidates', 'import_batches', 'rebuild_runs', 'english_meta',
    'practice_sessions', 'practice_records', 'rating_overrides', 'note_orphans',
    'template_applies', 'sentence_parses',
  ]) {
    assert.ok(tables.includes(name), name);
  }
  const columns = db.prepare('PRAGMA table_info(translation_cards)').all().map((row) => row.name);
  for (const name of ['focus_en', 'focus_blocks', 'accepted_answers', 'legacy', 'lemma', 'note']) {
    assert.ok(columns.includes(name), name);
  }
  const second = translationReview.initPluginData();
  assert.equal(second.ok, true);
});

test('导入 119 条：只入库可默写词组，例句留在附加字段', () => {
  const result = translationReview.importFile(path.join(__dirname, 'fixtures', 'english-phrase-119.csv'));
  assert.equal(result.parsed, 119);
  assert.ok(result.ready >= 110, JSON.stringify(result));
  assert.ok(result.inserted >= 110, JSON.stringify(result));
  assert.ok(result.needsReview >= 1);
  const cards = translationReview.listCards({ limit: 5 });
  assert.ok(cards.length > 0);
  const card = cards[0];
  assert.ok(card.focus_en);
  assert.ok(Array.isArray(card.focus_blocks));
  assert.ok(card.example_en);
  assert.ok(!card.focus_blocks.includes(card.example_en));
});

test('词组卡判分不读取例句', () => {
  const card = translationReview.listCards({ limit: 200 }).find((item) => item.focus_blocks.length > 0);
  assert.ok(card);
  const before = translationReview.submitReview({ cardId: card.id, userAnswer: card.focus_en });
  assert.equal(before.grade.verdict, 'correct');
  assert.equal(before.grade.score, 1);
});

test('D5 同卡两题：默写后进入拼写，两题完成只调度一次', () => {
  const card = translationReview.listCards({ limit: 200 })
    .find((item, index) => index > 0 && item.focus_blocks.length > 0);
  assert.ok(card);
  const write = translationReview.submitReview({ cardId: card.id, userAnswer: card.focus_en, questionType: 'write' });
  assert.equal(write.stage, 'spell');
  assert.equal(write.needSpell, true);
  const spell = translationReview.submitReview({
    cardId: card.id, userAnswer: card.focus_en, questionType: 'spell', durationMs: 2000,
  });
  assert.equal(spell.stage, 'done');
  assert.ok([3, 4].includes(spell.rating), String(spell.rating));
  const db = store.openDatabase('english-learning', 'english-learning.db');
  const types = db.prepare('SELECT question_type FROM translation_reviews WHERE session_id = ?').all(spell.sessionId);
  assert.deepEqual(types.map((row) => row.question_type).sort(), ['spell', 'write']);
  const session = db.prepare('SELECT session_completed FROM card_sessions WHERE id = ?').get(spell.sessionId);
  assert.equal(session.session_completed, 1);
  const duplicate = translationReview.submitReview({ cardId: card.id, userAnswer: card.focus_en, questionType: 'spell' });
  assert.equal(duplicate.duplicate, true);
});

test('重建词库先备份再清空，并写入审计', () => {
  const refused = translationReview.rebuildLibrary({ confirm: false });
  assert.equal(refused.success, false);
  const result = translationReview.rebuildLibrary({ confirm: true });
  assert.equal(result.success, true, result.message);
  assert.ok(result.backupRel);
  assert.equal(translationReview.getStats().total, 0);
  const db = store.openDatabase('english-learning', 'english-learning.db');
  const runs = db.prepare('SELECT COUNT(*) AS n FROM rebuild_runs').get().n;
  assert.equal(runs, 1);
  const backup = path.join(pluginDir, 'data', result.backupRel);
  assert.equal(fs.existsSync(backup), true);
});