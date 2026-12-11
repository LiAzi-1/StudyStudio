'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('paper-answer-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const migrate = require('../src/main/english/paper/migrate.js');
const answerImport = require('../src/main/english/paper/answerImport.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
migrate.ensureQuizSchema(db);
migrate.ensureAnswerSchema(db);
answerImport.attach({ getDb: () => db });
test.after(() => { try { store.closeAll(); } catch { /* 忽略 */ } });

const now = '2026-12-04T00:00:00.000Z';
const WORD_BANK = 'A)alleviate I)loose B)clarity J)majestic C)cognitive K)interrogation D)composers L)recover E)hurt M)sign';

function seed() {
  db.prepare('INSERT INTO paper_documents (id,title,file_name,kind,page_count,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('paper_x', '测试真题卷', 't.txt', 'txt', 0, now, now);
  const insP = db.prepare('INSERT INTO paper_paragraphs (id,paper_id,idx,text,is_heading) VALUES (?,?,?,?,0)');
  insP.run('p_wb', 'paper_x', 0, WORD_BANK);
  insP.run('p_body', 'paper_x', 1, 'The police conducted a thorough interrogation of the suspect last night.');
  db.prepare(`INSERT INTO translation_cards
    (id,deck_id,prompt_zh,answer_en,due_at,focus_en,focus_blocks,card_kind,primary_category,extraction_status,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?)`)
    .run('card_x', 'deck_1', '审讯', 'A)alleviate I)loose', now, 'interrogation', '["interrogation"]', 'word', 'new', 'ready', now, now);
  db.prepare(`INSERT INTO paper_examples
    (id,paper_id,paragraph_id,card_id,focus_key,text,text_hash,is_primary,origin,is_deleted,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,1,'mark',0,?,?)`)
    .run('ex_x', 'paper_x', 'p_wb', 'card_x', 'interrogation', WORD_BANK, 'hash_wb', now, now);
}
seed();

test('parseAnswers：单行 / 范围 / 表格', () => {
  const list = answerImport.parseAnswers('1. A\n2. B 解析：因为\n3-5: CDE\n10\tA\t表格解析');
  const map = Object.fromEntries(list.map((x) => [x.questionNo, x.answer]));
  assert.equal(map[1], 'A');
  assert.equal(map[2], 'B');
  assert.equal(map[3], 'C');
  assert.equal(map[5], 'E');
  assert.equal(map[10], 'A');
  assert.equal(list.find((x) => x.questionNo === 2).analysis, '因为');
});

test('importAnswerDoc：解析答案卷并入库', async () => {
  const file = path.join(base, 'answer.txt');
  fs.writeFileSync(file, '1. A\n2. C 解析：原文依据\n3. B\n');
  const res = await answerImport.importAnswerDoc({ filePath: file, paperId: 'paper_x' });
  assert.equal(res.ok, true);
  assert.equal(res.questionCount, 3);
  const rows = db.prepare('SELECT COUNT(*) AS n FROM paper_answers WHERE paper_id = ?').get('paper_x').n;
  assert.equal(rows, 3);
  assert.equal(db.prepare('SELECT answer_status FROM paper_documents WHERE id = ?').get('paper_x').answer_status, 'ready');
});

test('getAnswers：按题号返回答案与解析', () => {
  const res = answerImport.getAnswers({ paperId: 'paper_x' });
  assert.equal(res.ok, true);
  assert.equal(res.answers.length, 3);
  const q2 = res.answers.find((a) => a.questionNo === 2);
  assert.equal(q2.answer, 'C');
  assert.equal(q2.analysis, '原文依据');
});

test('exampleRepair：词表型主例句替换为正文原句并同步卡片', () => {
  const dry = answerImport.exampleRepair({ paperId: 'paper_x', dryRun: true });
  assert.equal(dry.ok, true);
  assert.ok(dry.proposals.some((p) => p.exampleId === 'ex_x'));
  const applied = answerImport.exampleRepair({ paperId: 'paper_x', dryRun: false });
  assert.equal(applied.repaired, 1);
  const ex = db.prepare('SELECT text FROM paper_examples WHERE id = ?').get('ex_x');
  assert.ok(/interrogation of the suspect/i.test(ex.text));
  assert.ok(!/A\)alleviate/.test(ex.text));
  const card = db.prepare('SELECT answer_en FROM translation_cards WHERE id = ?').get('card_x');
  assert.equal(card.answer_en, ex.text);
});