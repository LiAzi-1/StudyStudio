'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('paper-p2-');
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

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
decks.attach({ getDb: () => db });
marks.attach({ getDb: () => db });
sentences.attach({ getDb: () => db });

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

function now() { return new Date().toISOString(); }

function addPaper(id, title, fileName = `${id}.pdf`) {
  db.prepare(`
    INSERT INTO paper_documents (id, title, file_name, kind, created_at, updated_at, extract_status, title_norm)
    VALUES (?, ?, ?, 'pdf', ?, ?, 'ready', ?)
  `).run(id, title, fileName, now(), now(), title.toLowerCase().replace(/\s+/g, ''));
}

function addParagraph(paperId, id, idx, text, blockLabel = 'Reading Comprehension') {
  db.prepare(`
    INSERT INTO paper_paragraphs (id, paper_id, idx, text, is_heading, section, block_key, block_order, block_label, confidence, needs_review, is_noise)
    VALUES (?, ?, ?, ?, 0, 'reading', 'b1', ?, ?, 'high', 0, 0)
  `).run(id, paperId, idx, text, idx + 1, blockLabel);
}

test('命名：基准名、同标题加后 4 位、非法字符、≤60、不出现序号', () => {
  const basePaper = { id: 'paper_abcdef12', title: '2023年6月CET-6' };
  assert.equal(decks.nameForPaper(basePaper, { existingNames: [] }), '真题卷 · 2023年6月CET-6');

  const other = [{ name: '真题卷 · 2023年6月CET-6', paperId: 'paper_other', deckKind: 'paper' }];
  assert.equal(decks.nameForPaper(basePaper, { existingNames: other }), '真题卷 · 2023年6月CET-6 · ef12');

  const third = other.concat([{ name: '真题卷 · 2023年6月CET-6 · ef12', paperId: 'paper_x', deckKind: 'paper' }]);
  const name = decks.nameForPaper(basePaper, { existingNames: third });
  assert.ok(name.length <= 60, name);
  assert.ok(!/（2）|\(2\)/.test(name));

  const dirty = decks.nameForPaper({ id: 'paper_1', title: 'A/B\\C:D*E?F"G<H>I|J' }, { existingNames: [] });
  assert.ok(!/[\\/:*?"<>|]/.test(dirty), dirty);

  const long = decks.nameForPaper({ id: 'paper_long', title: 'X'.repeat(200) }, { existingNames: [] });
  assert.ok(long.length <= 60, String(long.length));

  assert.equal(decks.nameForPaper({ id: 'paper_empty', title: '' }, { existingNames: [] }), '真题卷 · 未命名试卷');
  assert.notEqual(decks.nameForPaper({ id: 'paper_empty', title: '' }, { existingNames: [] }), '真题卷');
});

test('建夹/复用/改名：一卷一夹，改名同事务同步，手动名不覆盖', () => {
  addPaper('p1', '2023年6月CET-6');
  const deck = decks.ensureForPaper('p1');
  assert.equal(deck.deck_kind, 'paper');
  assert.equal(deck.paper_id, 'p1');
  assert.equal(deck.name, '真题卷 · 2023年6月CET-6');
  assert.equal(db.prepare('SELECT deck_id FROM paper_documents WHERE id = ?').get('p1').deck_id, deck.id);

  const again = decks.ensureForPaper('p1');
  assert.equal(again.id, deck.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM translation_decks WHERE paper_id = ?').get('p1').n, 1);

  addPaper('p2', '2023年6月CET-6');
  const second = decks.ensureForPaper('p2');
  assert.notEqual(second.id, deck.id);
  assert.ok(second.name.endsWith(' · p2'), second.name);

  const renamed = decks.renamePaper({ paperId: 'p1', title: '2024年12月CET-6' });
  assert.equal(renamed.ok, true);
  assert.equal(renamed.deckNameChanged, true);
  assert.equal(db.prepare('SELECT name FROM translation_decks WHERE id = ?').get(deck.id).name, '真题卷 · 2024年12月CET-6');

  db.prepare('UPDATE translation_decks SET name_auto = 0, name = ? WHERE id = ?').run('我的手动名', deck.id);
  const manual = decks.renamePaper({ paperId: 'p1', title: '2025年6月CET-6' });
  assert.equal(manual.ok, true);
  assert.equal(manual.deckNameChanged, false);
  assert.equal(manual.reason, 'manual_name');
  assert.equal(db.prepare('SELECT name FROM translation_decks WHERE id = ?').get(deck.id).name, '我的手动名');
});

test('勾画：段落校验、重复词上下文定位、跨段拒绝', () => {
  addPaper('p3', '定位卷');
  addParagraph('p3', 'p3-1', 0, 'The witness saw the witness near the door.');
  addParagraph('p3', 'p3-2', 1, 'A different elsewhere sentence.');

  const exact = marks.addMark({
    paperId: 'p3', paragraphId: 'p3-1', text: 'witness', start: 4, end: 11, category: 'new',
  });
  assert.equal(exact.ok, true);
  assert.equal(exact.relocated, false);

  const ambiguous = marks.addMark({
    paperId: 'p3', paragraphId: 'p3-1', text: 'witness', start: 30, end: 37, category: 'new',
  });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.code, 'E-PAPER-303');

  const crossParagraph = marks.addMark({
    paperId: 'p3', paragraphId: 'p3-1', text: 'elsewhere', start: 0, end: 9, category: 'new',
  });
  assert.equal(crossParagraph.ok, false);
  assert.equal(crossParagraph.code, 'E-PAPER-304');

  const missing = marks.addMark({
    paperId: 'p3', paragraphId: 'p3-1', text: 'nothing', start: 100, end: 107, category: 'new',
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'E-PAPER-302');
});

test('入库事务链：建夹→建卡→例句→回写；第二条例句不改 answer_en', () => {
  addPaper('p4', '入库卷');
  addParagraph('p4', 'p4-1', 0, 'The witness said the witness was calm. She left at noon.');

  const created = marks.addMark({ paperId: 'p4', paragraphId: 'p4-1', text: 'witness', start: 4, end: 11, category: 'new' });
  assert.equal(created.ok, true);
  assert.equal(created.mark.text, 'witness');

  const blocked = marks.addMarkToDeck({ markId: created.mark.id, hintZh: '   ' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'E-PAPER-307');

  const saved = marks.addMarkToDeck({ markId: created.mark.id, hintZh: '目击者', category: 'new' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.ok(saved.cardId);
  assert.ok(saved.exampleId);
  assert.equal(saved.deck.name, '真题卷 · 入库卷');
  assert.equal(saved.duplicateExample, false);
  assert.equal(saved.isPrimary, true);

  const mark = db.prepare('SELECT * FROM paper_marks WHERE id = ?').get(created.mark.id);
  assert.equal(mark.card_id, saved.cardId);
  assert.equal(mark.example_id, saved.exampleId);

  const card = db.prepare('SELECT * FROM translation_cards WHERE id = ?').get(saved.cardId);
  assert.ok(card.answer_en.includes('witness'));
  assert.equal(card.answer_en, 'The witness said the witness was calm.');
  assert.notEqual(card.answer_en, 'The witness said the witness was calm. She left at noon.');

  const firstExample = db.prepare('SELECT * FROM paper_examples WHERE id = ?').get(saved.exampleId);
  assert.equal(firstExample.is_primary, 1);
  assert.equal(firstExample.origin, 'mark');
  assert.equal(firstExample.provenance_status, 'resolved');

  const again = marks.addMarkToDeck({ markId: created.mark.id, hintZh: '目击者' });
  assert.equal(again.ok, true);
  assert.equal(again.alreadyLinked, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n, 1);

  addPaper('p5', '第二卷');
  addParagraph('p5', 'p5-1', 0, 'Another witness appeared at dusk.');
  const secondMark = marks.addMark({ paperId: 'p5', paragraphId: 'p5-1', text: 'witness', start: 8, end: 15, category: 'new' });
  const secondSaved = marks.addMarkToDeck({ markId: secondMark.mark.id, hintZh: '目击者' });
  assert.equal(secondSaved.ok, true, JSON.stringify(secondSaved));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_examples').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_examples WHERE is_primary = 1').get().n, 1);
  assert.equal(db.prepare('SELECT answer_en FROM translation_cards WHERE id = ?').get(saved.cardId).answer_en, card.answer_en);
});

test('句级勾画：扩展完整句、重复勾画复用资产、软删不删卡', () => {
  addPaper('p6', '长难句卷');
  addParagraph('p6', 'p6-1', 0, 'Mr. Smith said the U.S. rate is 3.5 percent. Another sentence.');

  const first = marks.sentenceMark({ paperId: 'p6', paragraphId: 'p6-1', start: 4, end: 10 });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.mark.markKind, 'sentence');
  assert.equal(first.mark.text, 'Mr. Smith said the U.S. rate is 3.5 percent.');
  assert.equal(first.reused, false);

  const second = marks.sentenceMark({ paperId: 'p6', paragraphId: 'p6-1', start: 20, end: 24 });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.reused, true);
  assert.equal(second.mark.sentenceId, first.mark.sentenceId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_sentences').get().n, 1);

  const listed = sentences.list({ paperId: 'p6' });
  assert.equal(listed.ok, true);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].refCount, 2);

  const removed = marks.removeMark({ markId: first.mark.id });
  assert.equal(removed.ok, true);
  assert.equal(db.prepare('SELECT practice_status FROM paper_sentences WHERE id = ?').get(first.mark.sentenceId).practice_status, 'none');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_sentences').get().n, 1);

  const zh = sentences.zhManual(first.mark.sentenceId, '  史密斯先生说美国利率是百分之三点五。  ');
  assert.equal(zh.ok, true);
  assert.ok(zh.zhManual.includes('史密斯'));

  const deleted = sentences.softDelete(first.mark.sentenceId);
  assert.equal(deleted.ok, true);
  assert.equal(db.prepare('SELECT is_deleted FROM paper_sentences WHERE id = ?').get(first.mark.sentenceId).is_deleted, 1);
  assert.equal(sentences.list({ paperId: 'p6' }).items.length, 0);
});

test('历史拆分：预览零写入、执行移动、二次幂等、7 天内回滚', () => {
  addPaper('p7', '2022年12月CET-4', 'p7.pdf');
  addParagraph('p7', 'p7-1', 0, 'A split candidate sentence.');

  const legacy = db.prepare(`
    INSERT INTO translation_decks (id, name, subject, deck_kind, paper_id, name_auto, created_at, updated_at)
    VALUES ('legacy_deck', '真题卷', '英语', 'manual', NULL, 1, ?, ?)
  `).run(now(), now());
  assert.ok(legacy);

  db.prepare(`
    INSERT INTO translation_cards (id, deck_id, subject, prompt_zh, answer_en, due_at, origin, source_type, source_ref, created_at, updated_at)
    VALUES ('card_p7', 'legacy_deck', '英语', '候选', 'A split candidate sentence.', ?, 'paper', 'paper', '2022年12月CET-4 · p7.pdf', ?, ?)
  `).run(now(), now(), now());
  db.prepare(`
    INSERT INTO translation_cards (id, deck_id, subject, prompt_zh, answer_en, due_at, origin, source_type, source_ref, created_at, updated_at)
    VALUES ('card_unknown', 'legacy_deck', '英语', '无出处', 'Another sentence.', ?, 'paper', 'paper', NULL, ?, ?)
  `).run(now(), now(), now());

  const beforeCards = db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n;
  const beforePaperDecks = db.prepare("SELECT COUNT(*) AS n FROM translation_decks WHERE deck_kind = 'paper'").get().n;
  const preview = decks.splitPreview({ sourceDeckId: 'legacy_deck' });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.ok(preview.previewToken);
  assert.equal(preview.targets.length, 1);
  assert.equal(preview.targets[0].deckName, '真题卷 · 2022年12月CET-4');
  assert.equal(preview.unresolvedCards.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n, beforeCards);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM translation_decks WHERE deck_kind = 'paper'").get().n, beforePaperDecks);

  const applied = decks.splitApply({ previewToken: preview.previewToken });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.moved, 1);
  assert.equal(applied.unresolved, 1);
  assert.equal(db.prepare("SELECT deck_id FROM translation_cards WHERE id = 'card_p7'").get().deck_id.startsWith('trdeck_'), true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM paper_split_items WHERE result = 'unresolved'").get().n, 1);

  const appliedAgain = decks.splitApply({ previewToken: preview.previewToken });
  assert.equal(appliedAgain.ok, false);
  assert.equal(appliedAgain.code, 'E-PAPER-403');

  const rolled = decks.splitRollback({ batchId: applied.batchId });
  assert.equal(rolled.ok, true, JSON.stringify(rolled));
  assert.equal(rolled.restored, 1);
  assert.equal(db.prepare("SELECT deck_id FROM translation_cards WHERE id = 'card_p7'").get().deck_id, 'legacy_deck');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM translation_decks WHERE deck_kind = 'paper'").get().n, beforePaperDecks);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM translation_cards WHERE deleted_at IS NOT NULL").get().n, 0);
});