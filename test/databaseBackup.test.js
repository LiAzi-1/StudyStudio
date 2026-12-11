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

function seed() {
  db.prepare('INSERT OR REPLACE INTO subjects (id, name, mode) VALUES (?, ?, ?)').run('subj_custom', '自建科目', 'learn');
  db.prepare(`
    INSERT OR REPLACE INTO papers (id, title, year, type, subject, province, question_count, duration, difficulty, subject_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('paper_1', '材料题卷', 2026, 'imported', 'xingce', '北京', 2, 120, 3, 'subj_custom');

  const insertQuestion = db.prepare(`
    INSERT OR REPLACE INTO questions
    (id, paper_id, order_num, type, category, sub_category, content, content_html, material_html, material_group_id, options, answer, analysis, analysis_html, difficulty, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertQuestion.run('q1', 'paper_1', 1, 'single', 'math', 'xuanze', '题干一', '<p>题干一</p>', '<p>材料正文</p>', 'm1',
    JSON.stringify([{ key: 'A', content: '选项A' }]), 'A', '解析', '<p>解析</p>', 2, 'tag1,tag2');
  insertQuestion.run('q2', 'paper_1', 2, 'single', 'math', 'xuanze', '', '<p><img src="img://figure-1.png"></p>', null, null,
    JSON.stringify([]), 'B', '', '', 2, '');

  db.prepare(`
    INSERT OR REPLACE INTO wrong_questions (id, question_id, paper_id, source_type, q_options, images, q_content)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('w1', 'q1', 'paper_1', 'platform', JSON.stringify([{ key: 'A', content: '选项A' }]), JSON.stringify(['img.png']), '题干一');

  db.prepare('INSERT OR REPLACE INTO notes (id, title, content, tags, pinned) VALUES (?, ?, ?, ?, ?)')
    .run('n1', '笔记一', '正文', JSON.stringify(['标签']), 1);
  db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)')
    .run('ai_settings', JSON.stringify({ apiKey: 'sk-live-secret-123', model: 'demo' }));
  db.prepare(`
    INSERT OR REPLACE INTO practice_records (id, paper_id, start_time, status, answers, correct_count, total_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('pr1', 'paper_1', '2026-01-01 10:00:00', 'completed', JSON.stringify({ q1: 'A' }), 1, 1);
}

seed();

test('DEF-003 导出覆盖 22 张表并带各表统计', () => {
  const backup = dbModule.exportAllData();
  const { TABLE_NAMES } = require('../src/main/backupSchema.js');
  assert.equal(backup.version, 4);
  assert.equal(TABLE_NAMES.length, 22);
  TABLE_NAMES.forEach((name) => {
    assert.ok(Array.isArray(backup.data[name]), `缺少 ${name}`);
    assert.ok(name in backup.stats, `统计缺少 ${name}`);
  });
  assert.ok(backup.stats.subjects >= 1, '预置科目 + 自建科目都应导出');
  assert.ok(backup.data.subjects.some((item) => item.id === 'subj_custom'));
  assert.equal(backup.stats.notes, 1);
  assert.equal(backup.stats.practice_records, 1);
});

test('DEF-002 / DEF-004 导出再导入：错题选项图片、材料、纯图片题、科目绑定完整保留', () => {
  const backup = dbModule.exportAllData();
  const result = dbModule.importAllData(backup);
  assert.equal(result.success, true, JSON.stringify(result.skipped).slice(0, 300));

  const wrong = db.prepare('SELECT * FROM wrong_questions WHERE id = ?').get('w1');
  assert.deepEqual(JSON.parse(wrong.q_options), [{ key: 'A', content: '选项A' }]);
  assert.deepEqual(JSON.parse(wrong.images), ['img.png']);

  const imageQuestion = db.prepare('SELECT * FROM questions WHERE id = ?').get('q2');
  assert.equal(imageQuestion.content, '');
  assert.match(imageQuestion.content_html, /figure-1\.png/);

  const paper = db.prepare('SELECT * FROM papers WHERE id = ?').get('paper_1');
  assert.equal(paper.subject_id, 'subj_custom');

  const material = db.prepare('SELECT material_html FROM questions WHERE id = ?').get('q1');
  assert.match(String(material.material_html || ''), /材料正文/);

  assert.equal(result.stats.wrong_questions, 1);
  assert.equal(result.stats.notes, 1);
});

test('DEF-006 默认导出不含完整 API Key，显式勾选才包含', () => {
  const masked = dbModule.exportAllData();
  assert.ok(!JSON.stringify(masked).includes('sk-live-secret-123'));
  assert.equal(masked.containsSecrets, true);

  const full = dbModule.exportAllData({ includeSecrets: true });
  assert.ok(JSON.stringify(full).includes('sk-live-secret-123'));
});

test('DEF-004 无法恢复的记录进入 skipped 报告而不是静默丢弃', () => {
  const payload = dbModule.exportAllData();
  payload.data.questions.push({ id: 'q_orphan', paper_id: 'missing_paper', order_num: 9, content: '孤儿题' });
  const result = dbModule.importAllData(payload);
  assert.equal(result.success, true);
  const skipped = result.skipped.find((item) => item.table === 'questions' && item.recordId === 'q_orphan');
  assert.ok(skipped, JSON.stringify(result.skipped));
  assert.match(skipped.reason, /试卷/);
});

test('旧版本备份（version 1、缺表、字符串 JSON）可导入并给出提示', () => {
  const legacy = {
    version: 1,
    data: {
      papers: [{ id: 'legacy_paper', title: '旧卷', year: 2024, type: 'imported', subject: 'xingce', question_count: 1, duration: 60, difficulty: 2 }],
      questions: [{ id: 'legacy_q', paper_id: 'legacy_paper', order_num: 1, content: '旧题', options: '[{"key":"A","content":"a"}]', answer: 'A' }],
      practice_records: [],
      wrong_questions: [{ id: 'legacy_w', question_id: 'legacy_q', paper_id: 'legacy_paper', source_type: 'platform', q_options: '[{"key":"A","content":"a"}]', images: '["a.png"]' }],
      app_settings: [],
      ai_chat_sessions: [],
      ai_chat_messages: [],
    },
  };
  const result = dbModule.importAllData(legacy);
  assert.equal(result.success, true);
  assert.ok(result.warnings.some((item) => item.includes('未包含')), result.warnings.join('；'));
  const wrong = db.prepare('SELECT * FROM wrong_questions WHERE id = ?').get('legacy_w');
  assert.deepEqual(JSON.parse(wrong.q_options), [{ key: 'A', content: 'a' }]);
  assert.deepEqual(JSON.parse(wrong.images), ['a.png']);
});
test('英语学习插件旧表随完整备份往返，不丢卡片与复习记录', () => {
  const translationReview = require('../src/main/translationReview.js');
  translationReview.ensureSchema();
  db.prepare(`
    INSERT OR REPLACE INTO translation_decks (id, name, subject) VALUES ('deck_1', '考研英语', '英语')
  `).run();
  db.prepare(`
    INSERT OR REPLACE INTO translation_cards
      (id, deck_id, prompt_zh, answer_en, due_at, state, reps)
    VALUES ('card_1', 'deck_1', '我喜欢学习', 'I enjoy studying', '2026-01-01T00:00:00.000Z', 0, 0)
  `).run();
  db.prepare(`
    INSERT OR REPLACE INTO translation_reviews (id, card_id, rating, reviewed_at) VALUES (1, 'card_1', 3, '2026-01-02T00:00:00.000Z')
  `).run();
  db.prepare(`
    INSERT OR REPLACE INTO translation_wrong_book (card_id, wrong_count) VALUES ('card_1', 2)
  `).run();

  const backup = dbModule.exportAllData();
  assert.equal(backup.stats.translation_cards, 1);
  assert.equal(backup.stats.translation_reviews, 1);
  assert.equal(backup.stats.translation_wrong_book, 1);

  ['translation_decks', 'translation_cards', 'translation_reviews', 'translation_wrong_book'].forEach((table) => {
    db.prepare(`DELETE FROM ${table}`).run();
  });
  const result = dbModule.importAllData(backup);
  assert.equal(result.success, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM translation_cards').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM translation_reviews').get().c, 1);
  assert.equal(db.prepare('SELECT wrong_count FROM translation_wrong_book WHERE card_id = ?').get('card_1').wrong_count, 2);
  assert.equal(db.prepare('SELECT answer_en FROM translation_cards WHERE id = ?').get('card_1').answer_en, 'I enjoy studying');
});