'use strict';
/**
 * 选词填空「选项表」被当成例句的回归：
 * - 抽题跳过选项表，回退到卡片答案句，不把 A)xxx 当题面；
 * - 自检报 E-PAPER-018；
 * - 「修复词表例句」用同一试卷正文里的真实原句替换，并同步卡片 answer_en。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('word-bank-');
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
const { detectWordBank } = require('../src/main/english/paper/wordBank.js');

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
const BODY = "The school set up a virtual noticeboard so families could read children's messages from home during the holidays.";
const BANK = 'A)alleviate I)loose B)clarity J)majestic C)cognitive K)mandatory D)composers L)recover E)hurt M)significantly F)inhibiting N)soothing G)interrogation O)wards H)intrinsically';

function seed() {
  db.prepare(`
    INSERT INTO paper_documents (id, title, file_name, kind, created_at, updated_at, extract_status)
    VALUES ('p_wb', '词表卷', 'p_wb.pdf', 'pdf', ?, ?, 'ready')
  `).run(now, now);
  const insPara = db.prepare(`
    INSERT INTO paper_paragraphs (id, paper_id, idx, text, is_heading, section, block_key, block_order, block_label, confidence, needs_review, is_noise)
    VALUES (?, 'p_wb', ?, ?, 0, 'reading', 'b1', ?, 'Reading', 'high', 0, 0)
  `);
  insPara.run('par_body', 0, BODY, 1);
  insPara.run('par_bank', 1, BANK, 2);

  db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, prompt_zh, answer_en, due_at, focus_en, focus_blocks, card_kind,
       primary_category, extraction_status, state, created_at, updated_at)
    VALUES ('card_wb', 'deck_wb', '虚拟的', ?, '2099-01-01T00:00:00.000Z', 'virtual', '["virtual"]', 'word',
       'new', 'ready', 0, ?, ?)
  `).run(BODY, now, now);

  db.prepare(`
    INSERT INTO paper_examples
      (id, paper_id, paragraph_id, card_id, focus_key, text, text_hash, is_primary, origin, is_deleted, created_at, updated_at)
    VALUES ('ex_wb', 'p_wb', 'par_bank', 'card_wb', 'virtual', ?, 'h_wb', 1, 'paper', 0, ?, ?)
  `).run(BANK, now, now);
}
seed();

test('detectWordBank：选项表命中，正文句子不命中', () => {
  assert.equal(detectWordBank(BANK), true);
  assert.equal(detectWordBank(BODY), false);
  assert.equal(detectWordBank('A)one B)two'), false);
});

test('自检报「例句取自选词填空选项表」并给出一键修复入口', () => {
  const check = doctor.selfCheck();
  const item = (check.items || []).find((entry) => entry.code === 'E-PAPER-018');
  assert.ok(item, '应检测到选项表例句');
  assert.equal(item.severity, 'degraded');
  assert.deepEqual(item.actions, ['fixWordBankExamples']);
});

test('抽题跳过选项表例句，回退到卡片答案句', () => {
  const session = quizSession.startSession({ scope: { decks: ['deck_wb'] }, count: 1, typedOnly: false });
  assert.equal(session.ok, true);
  const item = session.items[0];
  assert.equal(item.cardId, 'card_wb');
  assert.ok(!/A\)alleviate/.test(item.exampleText || ''), '题面不应是选项表');
  assert.equal(item.exampleText, BODY);
  assert.equal(item.blanked, true);
  quizSession.abandonSession({ sessionId: session.sessionId });
});

test('修复词表例句：替换为正文原句并同步卡片 answer_en，重复执行幂等', () => {
  const result = doctor.action({ name: 'fixWordBankExamples', confirm: true });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.ok(result.repaired >= 1);
  const row = db.prepare("SELECT text, paragraph_id FROM paper_examples WHERE id = 'ex_wb'").get();
  assert.equal(row.text, BODY);
  assert.equal(row.paragraph_id, 'par_body');
  const card = db.prepare("SELECT answer_en FROM translation_cards WHERE id = 'card_wb'").get();
  assert.equal(card.answer_en, BODY);

  const check = doctor.selfCheck();
  assert.equal((check.items || []).some((entry) => entry.code === 'E-PAPER-018'), false, '修复后不应再报');

  const again = doctor.action({ name: 'fixWordBankExamples', confirm: true });
  assert.equal(again.success, true);
  assert.equal(again.repaired, 0, '重复执行应为 0 条');
});
