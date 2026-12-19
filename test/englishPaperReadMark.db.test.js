'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('paper-readmark-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');

fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const papers = require('../src/main/english/paper/papers.js');
const marks = require('../src/main/english/paper/marks.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();

const db = store.openDatabase('english-learning', 'english-learning.db');
papers.listPapers(); // 触发 paper_* 建表
marks.attach({ getDb: () => db });

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

test('阅读标记只做标注：不纠错、不自动入词库，显式入库也会被拒绝', () => {
  const now = new Date().toISOString();
  db.prepare('INSERT INTO paper_documents (id, title, file_name, kind, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run('paper_read', '阅读标记测试', 't.pdf', 'pdf', now, now);
  db.prepare('INSERT INTO paper_paragraphs (id, paper_id, idx, text, is_heading) VALUES (?,?,?,?,?)')
    .run('p_read_0', 'paper_read', 0, 'The goverment announced a new plan.', 0);

  const added = marks.addMark({
    paperId: 'paper_read',
    paragraphId: 'p_read_0',
    text: 'goverment',
    start: 4,
    end: 13,
    category: 'read',
  });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.mark.category, 'read');
  assert.equal(added.corrected, null);
  assert.equal(added.mark.markKind, 'word');
  assert.equal(added.mark.cardId, '');

  const row = db.prepare('SELECT category, card_id FROM paper_marks WHERE id = ?').get(added.mark.id);
  assert.equal(row.category, 'read');
  assert.equal(row.card_id, null);

  const deck = marks.addMarkToDeck({ markId: added.mark.id, hintZh: '政府' });
  assert.equal(deck.ok, false);
  assert.equal(deck.code, 'E-PAPER-308');

  const hasCards = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'translation_cards'").get().n;
  if (hasCards) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n, 0);
  }
  const after = db.prepare('SELECT card_id FROM paper_marks WHERE id = ?').get(added.mark.id);
  assert.equal(after.card_id, null);
});

test('阅读标记支持短语与长句，不被识别为长难句', () => {
  const added = marks.addMark({
    paperId: 'paper_read',
    paragraphId: 'p_read_0',
    text: 'a new plan',
    start: 24,
    end: 34,
    category: 'read',
  });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.mark.markKind, 'phrase');
  assert.equal(added.mark.category, 'read');
});
