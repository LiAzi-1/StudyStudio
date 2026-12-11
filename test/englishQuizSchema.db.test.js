'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { ensureQuizSchema } = require('../src/main/english/paper/migrate.js');

test('ensureQuizSchema：幂等补列与建表', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE paper_examples (id TEXT PRIMARY KEY)');
  ensureQuizSchema(db);
  ensureQuizSchema(db);

  const columns = db.prepare('PRAGMA table_info(paper_examples)').all().map((row) => row.name);
  for (const name of ['blank_start', 'blank_end', 'blank_source', 'alt_answers']) {
    assert.ok(columns.includes(name), `paper_examples 缺少列 ${name}`);
  }
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  assert.ok(tables.includes('quiz_sessions'), '缺少 quiz_sessions 表');
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((row) => row.name);
  assert.ok(indexes.includes('idx_quiz_sessions_status'), '缺少 quiz_sessions 索引');
  db.close();
});

test('ensureQuizSchema：无 paper_examples 表时不报错', () => {
  const db = new Database(':memory:');
  assert.doesNotThrow(() => ensureQuizSchema(db));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name);
  assert.ok(tables.includes('quiz_sessions'));
  db.close();
});