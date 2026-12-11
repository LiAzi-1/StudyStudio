'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('paper-sentence-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const marks = require('../src/main/english/paper/marks.js');
const sentences = require('../src/main/english/paper/sentences.js');
const practice = require('../src/main/english/paper/practice.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
marks.attach({ getDb: () => db });
practice.attach({ getDb: () => db });

let aiCalls = 0;
let aiMode = 'ok';
const aiReply = {
  en: 'The witness said that the plan would work.',
  main: [{ t: 'The witness', r: '主语' }, { t: 'said', r: '谓语' }],
  parts: [{ t: 'that the plan would work', r: '宾语从句' }],
  points: ['先抓主句，再看宾语从句'],
  zh: '目击者说这个计划会奏效。',
};

sentences.attach({
  getDb: () => db,
  getSettings: () => ({ model: 'stub', apiKey: 'stub-key' }),
  aiStatus: (settings) => ({ available: Boolean(settings?.apiKey) }),
  aiComplete: async () => {
    aiCalls += 1;
    if (aiMode === 'invalid') return { success: true, content: '这不是 JSON' };
    if (aiMode === 'fail') return { success: false, error: 'boom' };
    return { success: true, content: JSON.stringify(aiReply) };
  },
});

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

function now() { return new Date().toISOString(); }

function addPaper(id, title) {
  db.prepare(`
    INSERT INTO paper_documents (id, title, file_name, kind, created_at, updated_at, extract_status)
    VALUES (?, ?, ?, 'pdf', ?, ?, 'ready')
  `).run(id, title, `${id}.pdf`, now(), now());
}

function addParagraph(paperId, id, idx, text) {
  db.prepare(`
    INSERT INTO paper_paragraphs (id, paper_id, idx, text, is_heading, section, block_key, block_order, confidence, needs_review, is_noise)
    VALUES (?, ?, ?, ?, 0, 'reading', 'b1', ?, 'high', 0, 0)
  `).run(id, paperId, idx, text, idx + 1);
}

function sentenceOf(paperId, paragraphId, start, end) {
  const result = marks.sentenceMark({ paperId, paragraphId, start, end });
  return result;
}

function countSafe(table) {
  try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } catch { return 0; }
}

test('解析：无 Key 走规则版、zh 为空、degradeReason=no_key', async () => {
  addPaper('ps1', '解析卷');
  addParagraph('ps1', 'ps1-1', 0, 'The witness said that the plan would work.');
  const marked = sentenceOf('ps1', 'ps1-1', 4, 11);
  assert.equal(marked.ok, true, JSON.stringify(marked));

  const saved = db.prepare('SELECT zh_manual FROM paper_sentences WHERE id = ?').get(marked.mark.sentenceId);
  assert.equal(saved.zh_manual, null);

  sentences.attach({
    getDb: () => db,
    getSettings: () => ({ model: 'stub' }),
    aiStatus: () => ({ available: false }),
  });
  aiCalls = 0;

  const result = await sentences.parse({ sentenceId: marked.mark.sentenceId });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.source, 'rule');
  assert.equal(result.degradeReason, 'no_key');
  assert.equal(result.parse.zh, '');
  assert.equal(result.zhAvailable, false);
  assert.equal(aiCalls, 0);

  const row = db.prepare('SELECT * FROM paper_sentences WHERE id = ?').get(marked.mark.sentenceId);
  assert.equal(row.parse_status, 'rule');
  assert.equal(row.parse_source, 'rule');
  assert.ok(row.parse_json);
});

test('解析：AI 成功入库、二次命中缓存不增调用、非法输出整条丢弃', async () => {
  addPaper('ps2', 'AI 卷');
  addParagraph('ps2', 'ps2-1', 0, aiReply.en);
  const marked = sentenceOf('ps2', 'ps2-1', 4, 11);
  const sentenceId = marked.mark.sentenceId;

  sentences.attach({
    getDb: () => db,
    getSettings: () => ({ model: 'stub', apiKey: 'stub-key' }),
    aiStatus: () => ({ available: true }),
    aiComplete: async () => {
      aiCalls += 1;
      return { success: true, content: JSON.stringify(aiReply) };
    },
  });

  aiCalls = 0;
  const first = await sentences.parse({ sentenceId });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.source, 'ai');
  assert.equal(first.parse.zh, aiReply.zh);
  assert.equal(aiCalls, 1);

  const traceBefore = db.prepare("SELECT COUNT(*) AS n FROM ai_traces WHERE purpose = 'paper_sentence_parse'").get().n;
  const second = await sentences.parse({ sentenceId });
  assert.equal(second.mode, 'cache-ai');
  assert.equal(aiCalls, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_traces WHERE purpose = 'paper_sentence_parse'").get().n, traceBefore);

  addPaper('ps3', '非法卷');
  addParagraph('ps3', 'ps3-1', 0, 'Another witness arrived at dusk.');
  const invalidMarked = sentenceOf('ps3', 'ps3-1', 8, 15);
  sentences.attach({
    getDb: () => db,
    getSettings: () => ({ model: 'stub', apiKey: 'stub-key' }),
    aiStatus: () => ({ available: true }),
    aiComplete: async () => ({ success: true, content: 'not-json' }),
  });
  const invalid = await sentences.parse({ sentenceId: invalidMarked.mark.sentenceId, force: true });
  assert.equal(invalid.ok, true, JSON.stringify(invalid));
  assert.equal(invalid.source, 'rule');
  assert.equal(invalid.degradeReason, 'invalid');
});

test('解析：超长句不调 AI、人工中文不被重解析清空', async () => {
  addPaper('ps4', '超长卷');
  const longText = 'The witness said ' + 'that the plan would work '.repeat(30) + 'today.';
  addParagraph('ps4', 'ps4-1', 0, longText);
  const marked = sentenceOf('ps4', 'ps4-1', 0, longText.length);
  assert.equal(marked.ok, true, JSON.stringify(marked));

  sentences.attach({
    getDb: () => db,
    getSettings: () => ({ model: 'stub', apiKey: 'stub-key' }),
    aiStatus: () => ({ available: true }),
    aiComplete: async () => {
      aiCalls += 1;
      return { success: true, content: JSON.stringify(aiReply) };
    },
  });
  aiCalls = 0;
  const result = await sentences.parse({ sentenceId: marked.mark.sentenceId });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.degradeReason, 'too_long');
  assert.equal(aiCalls, 0);

  sentences.zhManual(marked.mark.sentenceId, '人工译文');
  await sentences.parse({ sentenceId: marked.mark.sentenceId, force: true });
  const row = db.prepare('SELECT zh_manual FROM paper_sentences WHERE id = ?').get(marked.mark.sentenceId);
  assert.equal(row.zh_manual, '人工译文');
});

test('练习：未解析句不在池、正确判分不污染复习、跳过三态、空作答不写行', async () => {
  addPaper('ps5', '练习卷');
  addParagraph('ps5', 'ps5-1', 0, 'The witness said that the plan would work.');
  addParagraph('ps5', 'ps5-2', 1, 'Another witness arrived at dusk.');
  addParagraph('ps5', 'ps5-3', 2, 'A third witness left at noon.');

  const first = sentenceOf('ps5', 'ps5-1', 4, 11);
  const second = sentenceOf('ps5', 'ps5-2', 8, 15);
  const third = sentenceOf('ps5', 'ps5-3', 2, 7);

  sentences.attach({
    getDb: () => db,
    getSettings: () => ({ model: 'stub', apiKey: 'stub-key' }),
    aiStatus: () => ({ available: true }),
    aiComplete: async () => ({ success: true, content: JSON.stringify(aiReply) }),
  });
  await sentences.parse({ sentenceId: first.mark.sentenceId, force: true });
  await sentences.parse({ sentenceId: second.mark.sentenceId, force: true });
  await sentences.parse({ sentenceId: third.mark.sentenceId, force: true });

  const dueBefore = db.prepare('SELECT id, due_at FROM translation_cards ORDER BY id').all();
  const reviewBefore = countSafe('translation_reviews');
  const phraseRecordsBefore = countSafe('practice_records');
  const sessionsBefore = countSafe('practice_sessions');
  const cardSessionsBefore = countSafe('card_sessions');

  const opened = practice.openSession({ paperId: 'ps5' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const sessionId = opened.session.id;
  assert.equal(opened.session.planned, 3);

  const empty = practice.submit({ sessionId, sentenceId: first.mark.sentenceId, answer: '   ' });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'E-PAPER-603');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_practice_records').get().n, 0);

  const submitted = practice.submit({
    sessionId,
    sentenceId: first.mark.sentenceId,
    answer: '目击者说这个计划会奏效。',
    hintLevel: 3,
  });
  assert.equal(submitted.ok, true, JSON.stringify(submitted));
  assert.equal(submitted.verdict, 'correct');
  assert.equal(submitted.isCompleted, true);
  assert.equal(submitted.referenceAvailable, true);

  const record = db.prepare('SELECT * FROM paper_practice_records ORDER BY created_at DESC LIMIT 1').get();
  assert.equal(record.fsrs_applied, 0);
  assert.equal(record.hint_level, 3);
  assert.equal(record.action_count, 1);

  const counts1 = practice.skip({ sessionId, sentenceId: second.mark.sentenceId });
  const counts2 = practice.skip({ sessionId, sentenceId: third.mark.sentenceId });
  assert.equal(counts1.ok, true);
  assert.equal(counts2.ok, true);
  const after = practice.skip({ sessionId, sentenceId: second.mark.sentenceId });
  assert.equal(after.ok, false);
  assert.equal(after.code, 'E-PAPER-602');

  const finalCounts = practice.close({ sessionId }).counts;
  assert.equal(finalCounts.completed, 1);
  assert.equal(finalCounts.actions, 3);
  assert.equal(finalCounts.skipped, 2);

  const dueAfter = db.prepare('SELECT id, due_at FROM translation_cards ORDER BY id').all();
  assert.deepEqual(dueAfter, dueBefore);
  assert.equal(countSafe('translation_reviews'), reviewBefore);
  assert.equal(countSafe('practice_records'), phraseRecordsBefore);
  assert.equal(countSafe('practice_sessions'), sessionsBefore);
  assert.equal(countSafe('card_sessions'), cardSessionsBefore);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_practice_records WHERE fsrs_applied <> 0').get().n, 0);

  const stats = practice.stats({});
  assert.equal(stats.ok, true);
  assert.ok(stats.today.actions >= 3);
  assert.equal(stats.today.wrong, 0);
});