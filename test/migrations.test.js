'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { mockElectron } = require('./helpers/mockElectron.js');
const { createTempDb } = require('./helpers/tmpDb.js');

const restore = mockElectron();
const dbModule = require('../src/main/database.js');
const { runMigrations, MIGRATIONS } = require('../src/main/migrations.js');

const tmp = createTempDb();
const db = dbModule.initDatabaseForTest(tmp.dbPath);

test.after(() => {
  try { dbModule.closeDatabase(); } catch { /* 已关闭 */ }
  tmp.cleanup();
  restore();
});

function resetMigrationState() {
  db.prepare('DELETE FROM schema_migrations').run();
  db.pragma('user_version = 0');
}

test('REQ-DATA-010 迁移可断点续跑且重复运行返回空 applied', () => {
  // 模拟已经跑过一轮的库：清空迁移记录，塞入需要规范化的历史数据
  resetMigrationState();
  db.prepare('INSERT OR REPLACE INTO wrong_questions (id, question_id, paper_id, q_options, images) VALUES (?, ?, ?, ?, ?)')
    .run('w_m', 'q_m', 'p_m', '"A"', 'img-a.png');
  db.prepare('INSERT OR REPLACE INTO notes (id, title, content, pinned, meta) VALUES (?, ?, ?, ?, ?)')
    .run('n_m', '迁移笔记', '正文', null, 'not-json');
  db.prepare('INSERT OR REPLACE INTO practice_records (id, start_time, answers) VALUES (?, ?, ?)')
    .run('r_m', '2026-01-01 08:00:00', 'not-json');

  const first = runMigrations(db);
  assert.deepEqual(first.applied, MIGRATIONS.map((item) => item.id));
  assert.equal(first.pending.length, 0);

  const wrong = db.prepare('SELECT q_options, images FROM wrong_questions WHERE id = ?').get('w_m');
  assert.deepEqual(JSON.parse(wrong.q_options), ['A']);
  assert.deepEqual(JSON.parse(wrong.images), ['img-a.png']);

  const note = db.prepare('SELECT pinned, meta FROM notes WHERE id = ?').get('n_m');
  assert.equal(note.pinned, 0);
  assert.equal(note.meta, null);

  const record = db.prepare('SELECT answers, meta FROM practice_records WHERE id = ?').get('r_m');
  assert.equal(record.answers, '{}');
  assert.ok(JSON.parse(record.meta).parseWarning);

  const columns = db.pragma('table_info(question_analysis_cache)').map((column) => column.name);
  assert.ok(columns.includes('analysis_version'));

  const second = runMigrations(db);
  assert.deepEqual(second.applied, []);
  assert.equal(second.pending.length, 0);
});

test('M004 按科目名回填 papers.subject_id', () => {
  resetMigrationState();
  db.prepare('INSERT OR REPLACE INTO subjects (id, name) VALUES (?, ?)').run('subj_math', '数学');
  db.prepare(`INSERT OR REPLACE INTO papers (id, title, year, type, subject, question_count, duration, difficulty)
    VALUES ('paper_m', '数学卷', 2026, 'imported', '数学', 0, 60, 2)`).run();

  runMigrations(db);
  const paper = db.prepare('SELECT subject_id FROM papers WHERE id = ?').get('paper_m');
  assert.equal(paper.subject_id, 'subj_math');
});