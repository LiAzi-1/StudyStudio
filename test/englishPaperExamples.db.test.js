'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('paper-examples-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const decks = require('../src/main/english/paper/decks.js');
const marks = require('../src/main/english/paper/marks.js');
const sentences = require('../src/main/english/paper/sentences.js');
const examples = require('../src/main/english/paper/examples.js');
const recommend = require('../src/main/english/paper/recommend.js');
const papers = require('../src/main/english/paper/papers.js');
const { focusKey } = require('../src/main/english/paper/normalize.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);

decks.attach({ getDb: () => db });
marks.attach({ getDb: () => db });
sentences.attach({ getDb: () => db });
examples.attach({ getDb: () => db });


let aiMode = 'ok';
const reply = { items: [{ en: 'made a statement', zh: '作出陈述' }, { en: 'gave testimony', zh: '作证' }] };
recommend.attach({
  getDb: () => db,
  getSettings: () => ({ model: 'stub', apiKey: 'stub-key' }),
  aiStatus: (settings) => ({ available: Boolean(settings?.apiKey) }),
  aiComplete: async () => {
    if (aiMode === 'invalid') return { success: true, content: 'bad' };
    return { success: true, content: JSON.stringify(reply) };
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
    INSERT INTO paper_paragraphs (id, paper_id, idx, text, is_heading, section, block_key, block_order, block_label, confidence, needs_review, is_noise)
    VALUES (?, ?, ?, ?, 0, 'reading', 'b1', ?, 'Reading', 'high', 0, 0)
  `).run(id, paperId, idx, text, idx + 1);
}

function markAndSave(paperId, paragraphId, text, start, end, meaning) {
  const mark = marks.addMark({ paperId, paragraphId, text, start, end, category: 'new' });
  assert.equal(mark.ok, true, JSON.stringify(mark));
  const saved = marks.addMarkToDeck({ markId: mark.mark.id, hintZh: meaning });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  return { mark, saved };
}

test('同词两卷：卡片 1 张、例句 2 条、出处不同、次要例句不改 answer_en', () => {
  addPaper('e1', '第一卷');
  addPaper('e2', '第二卷');
  addParagraph('e1', 'e1-1', 0, 'The witness said the plan would work. Next sentence.');
  addParagraph('e2', 'e2-1', 0, 'Another witness appeared at dusk.');

  const first = markAndSave('e1', 'e1-1', 'witness', 4, 11, '目击者');
  const second = markAndSave('e2', 'e2-1', 'witness', 8, 15, '目击者');

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_examples').get().n, 2);
  assert.equal(second.saved.cardId, first.saved.cardId);

  const card = db.prepare('SELECT * FROM translation_cards WHERE id = ?').get(first.saved.cardId);
  assert.equal(card.answer_en, 'The witness said the plan would work.');
  const dueBefore = card.due_at;

  const rows = db.prepare('SELECT * FROM paper_examples ORDER BY created_at ASC').all();
  assert.equal(rows.filter((row) => row.is_primary === 1).length, 1);
  assert.notEqual(rows[0].source_label, rows[1].source_label);
  assert.equal(rows[1].card_id, first.saved.cardId);

  const projected = translationReview.listCards({ deckId: first.saved.deck.id });
  const target = projected.find((item) => item.id === first.saved.cardId);
  assert.ok(target);
  assert.ok(target.example_en);
  assert.ok(target.example_source);
  assert.equal(target.example_source_status, 'resolved');
  assert.equal(target.example_paper_id, 'e1');

  assert.equal(db.prepare('SELECT due_at FROM translation_cards WHERE id = ?').get(card.id).due_at, dueBefore);
});

test('同词同句重复：appear_count+1、行数不变；主例句删除后自动选新主', () => {
  const key = focusKey('witness');
  const before = examples.list({ focusKey: key, limit: 20 });
  assert.equal(before.total, 2);

  const again = examples.upsert({
    cardId: db.prepare('SELECT id FROM translation_cards LIMIT 1').get().id,
    paperId: 'e1',
    paragraphId: 'e1-1',
    focus: 'witness',
    example: 'The witness said the plan would work.',
    sourceLabel: '第一卷 · Reading · 第 1 段',
    location: { paragraphIdx: 0 },
  });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  const after = examples.list({ focusKey: key, limit: 20 });
  assert.equal(after.total, 2);
  const row = db.prepare("SELECT appear_count FROM paper_examples WHERE text = 'The witness said the plan would work.'").get();
  assert.ok(row.appear_count >= 2);

  const primary = after.primary;
  assert.ok(primary);
  const dueBefore = db.prepare('SELECT due_at FROM translation_cards LIMIT 1').get().due_at;
  const removed = examples.remove({ exampleId: primary.id });
  assert.equal(removed.ok, true);
  assert.ok(removed.nextPrimaryId);
  const next = examples.list({ focusKey: key, limit: 20 });
  assert.equal(next.total, 1);
  assert.ok(next.primary);
  assert.equal(db.prepare('SELECT due_at FROM translation_cards LIMIT 1').get().due_at, dueBefore);
});

test('第 21 条例句入库成功，list 返回 truncated', () => {
  const key = focusKey('witness');
  const cardId = db.prepare('SELECT id FROM translation_cards LIMIT 1').get().id;
  for (let index = 0; index < 20; index += 1) {
    const result = examples.upsert({
      cardId,
      paperId: 'e2',
      paragraphId: 'e2-1',
      focus: 'witness',
      example: `Extra example sentence number ${index} about the witness.`,
      sourceLabel: `第二卷 · Reading · 第 ${index + 2} 段`,
      location: { paragraphIdx: index + 1 },
    });
    assert.equal(result.ok, true, JSON.stringify(result));
  }
  const listed = examples.list({ focusKey: key, limit: 20 });
  assert.equal(listed.total, 21);
  assert.equal(listed.items.length + (listed.primary ? 1 : 0), 20);
  assert.equal(listed.truncated, true);
});

test('删卷：软删进回收站可恢复，卡片保留，出处变 paper_deleted 不可跳', () => {
  const cardBefore = db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n;
  const title = db.prepare('SELECT title FROM paper_documents WHERE id = ?').get('e1').title;
  assert.ok(title);

  const cardId = db.prepare('SELECT id FROM translation_cards LIMIT 1').get().id;
  const fresh = examples.upsert({
    cardId,
    paperId: 'e1',
    paragraphId: 'e1-1',
    focus: 'witness',
    example: 'A fresh witness statement from the first paper.',
    sourceLabel: '第一卷 · Reading · 第 1 段',
    location: { paragraphIdx: 0 },
  });
  assert.equal(fresh.ok, true, JSON.stringify(fresh));

  const paragraphsBefore = db.prepare("SELECT COUNT(*) AS n FROM paper_paragraphs WHERE paper_id = 'e1'").get().n;
  const marksBefore = db.prepare("SELECT COUNT(*) AS n FROM paper_marks WHERE paper_id = 'e1'").get().n;
  const sentencesBefore = db.prepare("SELECT COUNT(*) AS n FROM paper_sentences WHERE paper_id = 'e1'").get().n;

  papers.deletePaper({ paperId: 'e1' });

  // 软删：试卷标记为已删除，段落/勾画/句子保留（可从回收站恢复），卡片不删
  assert.equal(db.prepare("SELECT is_deleted FROM paper_documents WHERE id = 'e1'").get().is_deleted, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM paper_paragraphs WHERE paper_id = 'e1'").get().n, paragraphsBefore);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM paper_marks WHERE paper_id = 'e1'").get().n, marksBefore);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM paper_sentences WHERE paper_id = 'e1'").get().n, sentencesBefore);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n, cardBefore);
  // 已删试卷不再出现在列表、也读不出来
  assert.equal(papers.listPapers().some((row) => row.id === 'e1'), false);
  assert.equal(papers.getPaper({ paperId: 'e1' }).ok, false);

  const key = focusKey('witness');
  const listed = examples.list({ focusKey: key, limit: 50 });
  const deleted = listed.items.concat(listed.primary ? [listed.primary] : [])
    .filter((item) => item.provenanceStatus === 'paper_deleted');
  assert.ok(deleted.length >= 1);
  assert.equal(deleted.every((item) => item.canJump === false), true);
  assert.ok(deleted.every((item) => item.text.length > 0));
});

test('推荐表达：生成 pending、确认 confirmed、无 Key 空列表、7 天复用不增调用', async () => {
  addPaper('e3', '推荐卷');
  addParagraph('e3', 'e3-1', 0, 'The defendant remained silent.');
  const saved = markAndSave('e3', 'e3-1', 'defendant', 4, 13, '被告');
  const cardId = saved.saved.cardId;

  const generated = await recommend.generate({ cardId });
  assert.equal(generated.ok, true, JSON.stringify(generated));
  assert.equal(generated.items.length, 2);
  assert.equal(generated.items.every((item) => item.status === 'pending'), true);
  assert.equal(generated.items.every((item) => item.source === 'ai'), true);

  for (const item of generated.items) {
    const confirmed = recommend.confirm({ id: item.id });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.item.status, 'confirmed');
  }
  const listed = recommend.list({ cardId });
  assert.equal(listed.items.filter((item) => item.status === 'confirmed').length, 2);

  const edited = recommend.edit({ id: listed.items[0].id, en: 'kept silent', zh: '保持沉默' });
  assert.equal(edited.ok, true);
  assert.equal(edited.item.source, 'user');

  aiMode = 'invalid';
  const traceBefore = db.prepare("SELECT COUNT(*) AS n FROM ai_traces WHERE purpose = 'paper_recommend'").get().n;
  const reused = await recommend.generate({ cardId });
  assert.equal(reused.reused, true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_traces WHERE purpose = 'paper_recommend'").get().n, traceBefore);

  addPaper('e4', '无 Key 卷');
  addParagraph('e4', 'e4-1', 0, 'A new appellant arrived.');
  const second = markAndSave('e4', 'e4-1', 'appellant', 6, 15, '上诉人');
  recommend.attach({
    getDb: () => db,
    getSettings: () => ({ model: 'stub' }),
    aiStatus: () => ({ available: false }),
  });
  aiMode = 'ok';
  const noKey = await recommend.generate({ cardId: second.saved.cardId });
  assert.equal(noKey.ok, true);
  assert.equal(noKey.reason, 'no_key');
  assert.equal(noKey.items.length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM card_recommendations WHERE card_id = ?").get(second.saved.cardId).n, 0);
});

test('唯一键未变：同词第二条例句 is_primary=0 且 answer_en 保持快照', () => {
  const row = db.prepare(`
    SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'ux_cards_business_key'
  `).get();
  assert.ok(row?.sql);
  assert.ok(/deck_id, lemma, sense_key, card_kind/.test(row.sql));

  const second = db.prepare('SELECT * FROM paper_examples WHERE is_primary = 0 AND is_deleted = 0 LIMIT 1').get();
  assert.ok(second);
  const card = db.prepare('SELECT answer_en FROM translation_cards WHERE id = ?').get(second.card_id);
  assert.ok(card.answer_en);
});