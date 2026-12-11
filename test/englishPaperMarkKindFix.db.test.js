'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('mark-kind-fix-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const markKindFix = require('../src/main/english/paper/markKindFix.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

const LONG = 'On the surface, the port seems busy, but its operations are automated.';
const SHORT = 'take care of';
const now = '2026-11-30T00:00:00.000Z';

function seed() {
  db.prepare('INSERT INTO paper_documents (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('paper_fix', '长难句迁移测试卷', now, now);
  db.prepare('INSERT INTO paper_paragraphs (id, paper_id, idx, text) VALUES (?, ?, ?, ?)')
    .run('para_long', 'paper_fix', 0, LONG);
  db.prepare('INSERT INTO paper_paragraphs (id, paper_id, idx, text) VALUES (?, ?, ?, ?)')
    .run('para_short', 'paper_fix', 1, SHORT);

  db.prepare('INSERT INTO translation_decks (id, name) VALUES (?, ?)')
    .run('deck_fix', '真题卷测试');
  db.prepare(`
    INSERT INTO translation_cards (id, deck_id, prompt_zh, answer_en, due_at, focus_en, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('card_long', 'deck_fix', '表面上港口繁忙', LONG, now, LONG, now, now);

  db.prepare(`
    INSERT INTO paper_marks
      (id, paper_id, paragraph_id, start_offset, end_offset, text, category, card_id, created_at, mark_kind, is_deleted)
    VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?, 'word', 0)
  `).run('mark_long', 'paper_fix', 'para_long', 0, LONG.length, LONG, 'card_long', now);

  db.prepare(`
    INSERT INTO paper_marks
      (id, paper_id, paragraph_id, start_offset, end_offset, text, category, card_id, created_at, mark_kind, is_deleted)
    VALUES (?, ?, ?, ?, ?, ?, 'new', NULL, ?, 'word', 0)
  `).run('mark_short', 'paper_fix', 'para_short', 0, SHORT.length, SHORT, now);
}

test('预览：只识别长句误标，不误伤短语', () => {
  seed();
  const result = markKindFix.preview(db);
  assert.equal(result.ok, true);
  assert.equal(result.scanned, 1);
  assert.equal(result.items[0].markId, 'mark_long');
  assert.equal(result.items[0].cardId, 'card_long');
});

test('执行：长句转为 sentence 并建句子库，整句卡软删', () => {
  const result = markKindFix.apply(db);
  assert.equal(result.ok, true);
  assert.equal(result.scanned, 1);
  assert.equal(result.migrated, 1);
  assert.equal(result.sentencesCreated, 1);
  assert.equal(result.sentencesReused, 0);
  assert.equal(result.cardsRemoved, 1);
  assert.ok(result.backupPath);

  const mark = db.prepare('SELECT * FROM paper_marks WHERE id = ?').get('mark_long');
  assert.equal(mark.mark_kind, 'sentence');
  assert.ok(mark.sentence_id);
  assert.equal(mark.text, LONG);
  assert.equal(mark.card_id, null);

  const sentence = db.prepare('SELECT * FROM paper_sentences WHERE id = ?').get(mark.sentence_id);
  assert.equal(sentence.text, LONG);
  assert.equal(sentence.paper_id, 'paper_fix');


  const card = db.prepare('SELECT deleted_at FROM translation_cards WHERE id = ?').get('card_long');
  assert.ok(card.deleted_at);

  const shortMark = db.prepare('SELECT mark_kind, sentence_id FROM paper_marks WHERE id = ?').get('mark_short');
  assert.equal(shortMark.mark_kind, 'word');
  assert.equal(shortMark.sentence_id, null);
});

test('幂等：再次预览与执行扫描数均为 0', () => {
  const preview = markKindFix.preview(db);
  assert.equal(preview.scanned, 0);
  const result = markKindFix.apply(db);
  assert.equal(result.scanned, 0);
  assert.equal(result.migrated, 0);
  assert.equal(result.backupPath, '');
});