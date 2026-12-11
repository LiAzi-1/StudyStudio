'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const { migrateV4, rollbackBackfill, migrationStatus, countRows } = require('../src/main/english/paper/migrate.js');

function createV3Db(file) {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE translation_cards (
      id TEXT PRIMARY KEY, deck_id TEXT, origin TEXT, source_type TEXT,
      focus_en TEXT, headword TEXT, pattern_en TEXT, answer_en TEXT,
      source_ref TEXT, deleted_at TEXT
    );
    CREATE TABLE translation_reviews (id TEXT PRIMARY KEY);
    CREATE TABLE translation_decks (
      id TEXT PRIMARY KEY, name TEXT, subject TEXT, source_file TEXT,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE english_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE english_meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE paper_documents (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, file_name TEXT, kind TEXT DEFAULT 'pdf',
      source_path TEXT, page_count INTEGER DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE paper_paragraphs (
      id TEXT PRIMARY KEY, paper_id TEXT NOT NULL, idx INTEGER, text TEXT, is_heading INTEGER DEFAULT 0
    );
    CREATE TABLE paper_marks (
      id TEXT PRIMARY KEY, paper_id TEXT NOT NULL, paragraph_id TEXT, start_offset INTEGER,
      end_offset INTEGER, text TEXT, category TEXT DEFAULT 'new', note TEXT, card_id TEXT, created_at TEXT NOT NULL
    );
  `);
  db.pragma('user_version = 3');
  return db;
}

function insertPaper(db, id, title, fileName, paragraphId, paragraphText) {
  const now = new Date().toISOString();
  db.prepare('INSERT INTO paper_documents (id,title,file_name,created_at,updated_at) VALUES (?,?,?,?,?)')
    .run(id, title, fileName, now, now);
  db.prepare('INSERT INTO paper_paragraphs (id,paper_id,idx,text,is_heading) VALUES (?,?,?,?,0)')
    .run(paragraphId, id, 0, paragraphText);
}

function insertCard(db, id, focus, answer, sourceRef) {
  db.prepare(`
    INSERT INTO translation_cards (id,deck_id,origin,source_type,focus_en,answer_en,source_ref,deleted_at)
    VALUES (?,?,?,?,?,?,?,NULL)
  `).run(id, 'deck-1', 'paper', 'paper', focus, answer, sourceRef);
}

test('v4 迁移：建 10 表、版本 4、行数守恒、回填 2/3、幂等、整批回滚', () => {
  const { makeTmpDir } = require('./helpers/tmpDir.js');
  const dir = makeTmpDir('paper-v4-');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'english-learning.db');
  const db = createV3Db(file);

  insertPaper(db, 'p1', '2024 真题', 'a.pdf', 'pg1', 'China has adopted effective measures to improve the environment.');
  insertCard(db, 'c1', 'adopt effective measures', 'China has adopted effective measures to improve the environment.', '2024 真题 · a.pdf');
  insertCard(db, 'c2', 'reduce labor costs', 'Digital technology has lowered labor costs.', '2024 真题 · a.pdf');
  insertCard(db, 'c3', 'empty example', '', '2024 真题 · a.pdf');

  const rowsBefore = countRows(db);
  const result = migrateV4(db);

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.skipped, false);
  assert.equal(result.version, 4);

  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  for (const name of ['paper_sentences', 'paper_examples', 'paper_parse_cache', 'paper_practice_sessions',
    'paper_practice_records', 'paper_split_batches', 'paper_split_items', 'card_recommendations',
    'recommendation_runs', 'paper_migration_runs']) {
    assert.ok(tables.includes(name), name);
  }
  assert.equal(Number(db.pragma('user_version', { simple: true })), 4);

  assert.equal(result.report.inserted, 2);
  assert.equal(result.report.skipped.empty_example, 1);
  assert.equal(result.report.failed, 0);

  const examples = db.prepare('SELECT * FROM paper_examples ORDER BY card_id').all();
  assert.equal(examples.length, 2);
  assert.ok(examples.every((row) => row.origin === 'backfill' && row.is_primary === 1));
  assert.ok(examples.every((row) => row.backfill_batch_id === result.batchId));

  assert.deepEqual(countRows(db), rowsBefore);

  const second = migrateV4(db);
  assert.equal(second.skipped, true);
  assert.equal(migrationStatus(db).ok, true);

  const removed = rollbackBackfill(db, result.batchId);
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_examples').get().n, 0);

  db.close();
});