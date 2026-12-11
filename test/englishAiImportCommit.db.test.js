'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const aiImport = require('../src/main/english/phrase/aiImport.js');

function setup() {
  const db = new Database(':memory:');
  db.exec("CREATE TABLE translation_decks (id TEXT PRIMARY KEY, name TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '英语', created_at TEXT, updated_at TEXT);");
  db.exec("CREATE TABLE translation_cards (id TEXT PRIMARY KEY, deck_id TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '英语', prompt_zh TEXT NOT NULL, answer_en TEXT NOT NULL, focus_en TEXT, focus_blocks TEXT, accepted_answers TEXT, card_kind TEXT, primary_category TEXT, extraction_status TEXT DEFAULT 'ready', state INTEGER DEFAULT 0, due_at TEXT, created_at TEXT, updated_at TEXT);");
  aiImport.attach({ getDb: () => db });
  return db;
}

test('commitDrafts：只写 ready、按 focus 去重、复用词库', () => {
  const db = setup();
  const drafts = [
    { status: 'ready', normalized: { focus: 'take measures', blocks: ['take', 'measures'], accepted: ['adopt measures'], hint: '采取措施', answer: 'We take measures.' } },
    { status: 'ready', normalized: { focus: 'in recent years', blocks: ['in recent years'], accepted: [], hint: '近年来', answer: 'In recent years...' } },
    { status: 'needsReview', normalized: { focus: 'bad cut', blocks: ['bad'] } },
  ];
  const r1 = aiImport.commitDrafts({ drafts });
  assert.equal(r1.ok, true);
  assert.equal(r1.inserted, 2);
  assert.equal(r1.skipped, 1);

  const r2 = aiImport.commitDrafts({ drafts });
  assert.equal(r2.inserted, 0);
  assert.equal(r2.skipped, 3);

  const rows = db.prepare('SELECT focus_en, focus_blocks, card_kind FROM translation_cards ORDER BY focus_en').all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => JSON.parse(row.focus_blocks).length >= 1));
  assert.ok(rows.some((row) => row.card_kind === 'phrase'));
  const decks = db.prepare('SELECT COUNT(*) AS n FROM translation_decks WHERE name = ?').get('AI 导入').n;
  assert.equal(decks, 1);
  db.close();
});