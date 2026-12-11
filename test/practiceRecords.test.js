'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { mockElectron } = require('./helpers/mockElectron.js');
const { createTempDb } = require('./helpers/tmpDb.js');

const restore = mockElectron();
const dbModule = require('../src/main/database.js');

const tmp = createTempDb();
const db = dbModule.initDatabaseForTest(tmp.dbPath);

test.after(() => {
  try { dbModule.closeDatabase(); } catch { /* 已关闭 */ }
  tmp.cleanup();
  restore();
});

function record(id, startTime, extra = {}) {
  return {
    id,
    paperId: 'paper_x',
    startTime,
    status: 'completed',
    answers: { q1: 'A' },
    correctCount: 1,
    totalCount: 1,
    accuracy: 100,
    ...extra,
  };
}

test('DEF-015 savePracticeRecord 连续保存不重置 created_at', () => {
  dbModule.savePracticeRecord(record('pr_twice', '2026-02-01 10:00:00'));
  const first = db.prepare('SELECT created_at FROM practice_records WHERE id = ?').get('pr_twice').created_at;
  dbModule.savePracticeRecord(record('pr_twice', '2026-02-01 10:00:00', { answers: { q1: 'B' } }));
  dbModule.savePracticeRecord(record('pr_twice', '2026-02-01 10:00:00', { status: 'ongoing' }));
  const again = db.prepare('SELECT created_at FROM practice_records WHERE id = ?').get('pr_twice').created_at;
  assert.equal(again, first);
});

test('DEF-010 单条 answers 脏数据不阻断练习历史查询', () => {
  dbModule.savePracticeRecord(record('pr_dirty', '2026-02-02 10:00:00'));
  db.prepare('UPDATE practice_records SET answers = ? WHERE id = ?').run('not-json', 'pr_dirty');
  const list = dbModule.getPracticeRecords();
  assert.ok(Array.isArray(list));
  const dirty = list.find((item) => item.id === 'pr_dirty');
  assert.deepEqual(dirty.answers, {});
  assert.ok(list.find((item) => item.id === 'pr_twice'));
});

test('REQ-DFX-003 练习记录分页返回 total / hasMore / badRecords', () => {
  for (let index = 1; index <= 5; index += 1) {
    dbModule.savePracticeRecord(record(`pr_page_${index}`, `2026-03-0${index} 09:00:00`));
  }
  const page = dbModule.getPracticeRecordsPage({ limit: 2, offset: 0 });
  assert.equal(page.items.length, 2);
  assert.ok(page.total >= 6);
  assert.equal(page.hasMore, true);

  const full = dbModule.getPracticeRecordsPage({ limit: 500, offset: 0 });
  assert.ok(full.badRecords.some((item) => item.id === 'pr_dirty'), JSON.stringify(full.badRecords));

  const repaired = dbModule.repairPracticeRecords({ ids: ['pr_dirty'] });
  assert.equal(repaired.repaired, 1);
  const after = dbModule.getPracticeRecordsPage({ limit: 500, offset: 0 });
  assert.ok(!after.badRecords.some((item) => item.id === 'pr_dirty'));
});

test('DEF-014 显式清空解析时 analysis_html 同步清空', () => {
  db.prepare(`INSERT OR REPLACE INTO papers (id, title, year, type, subject, question_count, duration, difficulty)
    VALUES ('paper_x', '测试卷', 2026, 'imported', 'xingce', 1, 60, 2)`).run();
  db.prepare(`INSERT OR REPLACE INTO questions (id, paper_id, order_num, type, content, options, answer, analysis, analysis_html)
    VALUES ('q_clear', 'paper_x', 1, 'single', '题干', '[]', 'A', '旧解析', '<p>旧解析</p>')`).run();

  dbModule.updateQuestionAnswer('q_clear', { analysis: '' });
  const cleared = db.prepare('SELECT analysis, analysis_html FROM questions WHERE id = ?').get('q_clear');
  assert.equal(String(cleared.analysis || ''), '');
  assert.equal(cleared.analysis_html, null);

  db.prepare('UPDATE questions SET analysis_html = ? WHERE id = ?').run('<p>保留</p>', 'q_clear');
  dbModule.updateQuestionAnswer('q_clear', { answer: 'B' });
  assert.equal(db.prepare('SELECT analysis_html FROM questions WHERE id = ?').get('q_clear').analysis_html, '<p>保留</p>');
});

test('REQ-DATA-012 重置范围默认保留笔记，开启开关才清除', () => {
  db.prepare('INSERT OR REPLACE INTO notes (id, title, content) VALUES (?, ?, ?)').run('note_reset', '保留我', '正文');

  const defaults = dbModule.resetUserData();
  assert.equal(defaults.cleared.notes, 0);
  assert.ok(defaults.preserved.notes >= 1);
  assert.ok(defaults.scope.willKeep.includes('全部笔记'));
  assert.ok(defaults.scope.willClear.includes('练习记录'));

  // 清掉上一步保留下来的笔记，只观察本次开关的作用
  db.prepare('DELETE FROM notes').run();
  db.prepare('INSERT OR REPLACE INTO notes (id, title, content) VALUES (?, ?, ?)').run('note_reset_2', '删除我', '正文');
  const scoped = dbModule.resetUserData({ clearNotes: true });
  assert.equal(scoped.cleared.notes, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notes').get().c, 0);
  assert.ok(scoped.scope.willClear.includes('全部笔记'));
});