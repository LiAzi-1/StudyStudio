'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('mark-category-');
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

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
marks.attach({ getDb: () => db });
test.after(() => { try { store.closeAll(); } catch { /* 忽略 */ } });

const now = '2026-12-04T00:00:00.000Z';

function addPaper(id, title) {
  db.prepare('INSERT INTO paper_documents (id,title,file_name,kind,created_at,updated_at,extract_status) VALUES (?,?,?,?,?,?,?)')
    .run(id, title, `${id}.txt`, 'txt', now, now, 'ready');
}
function addParagraph(paperId, id, text) {
  db.prepare("INSERT INTO paper_paragraphs (id,paper_id,idx,text,is_heading,section,block_key,block_order,block_label) VALUES (?,?,?,?,0,'reading','b1',1,'Reading')")
    .run(id, paperId, 0, text);
}
function addCard(id, focus) {
  db.prepare(`INSERT INTO translation_cards
    (id,deck_id,prompt_zh,answer_en,due_at,focus_en,focus_blocks,card_kind,primary_category,extraction_status,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?)`)
    .run(id, 'deck_1', `${focus} 释义`, `${focus} example`, now, focus, JSON.stringify([focus]), 'word', 'new', 'ready', now, now);
}
function addMark(id, paperId, paragraphId, text, cardId, category = 'new') {
  db.prepare(`INSERT INTO paper_marks
    (id,paper_id,paragraph_id,start_offset,end_offset,text,category,card_id,created_at,mark_kind,is_deleted)
    VALUES (?,?,?,0,5,?,?,?,?,'word',0)`)
    .run(id, paperId, paragraphId, text, category, cardId, now);
}

addPaper('paper_a', 'A卷');
addParagraph('paper_a', 'pa1', 'The dopamine effect is strong.');
addCard('card_x', 'dopamine');
addMark('m_x', 'paper_a', 'pa1', 'dopamine', 'card_x');

const markRow = () => db.prepare('SELECT category, updated_at FROM paper_marks WHERE id = ?').get('m_x');
const cardCat = () => db.prepare('SELECT primary_category FROM translation_cards WHERE id = ?').get('card_x').primary_category;

test('改分类：标记与已入词库卡片同步更新', () => {
  assert.equal(markRow().category, 'new');
  const res = marks.updateMarkCategory({ markId: 'm_x', category: 'writing' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.category, 'writing');
  assert.equal(res.cardSynced, true);
  assert.equal(markRow().category, 'writing', '标记分类应更新');
  assert.equal(cardCat(), 'writing', '已入词库卡片分类应同步');
});

test('改分类到 read：只改标记，卡片不改成 read（词库无该分类）', () => {
  const res = marks.updateMarkCategory({ markId: 'm_x', category: 'read' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.category, 'read');
  assert.equal(res.cardSynced, false);
  assert.equal(markRow().category, 'read');
  assert.equal(cardCat(), 'writing', '卡片分类应保持上一次的写作词汇，不被改成 read');
});

test('同分类或无效分类：幂等 / 拒绝', () => {
  const same = marks.updateMarkCategory({ markId: 'm_x', category: 'read' });
  assert.equal(same.ok, true);
  assert.equal(same.unchanged, true);

  const bad = marks.updateMarkCategory({ markId: 'm_x', category: 'nonsense' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E-PAPER-309');

  const missing = marks.updateMarkCategory({ markId: 'nope', category: 'rare' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'E-PAPER-301');
});

test('未入词库的标记：只改标记本身', () => {
  db.prepare(`INSERT INTO paper_marks (id,paper_id,paragraph_id,start_offset,end_offset,text,category,card_id,created_at,mark_kind,is_deleted)
    VALUES ('m_plain','paper_a','pa1',0,5,'effect','new',NULL,?,'word',0)`).run(now);
  const res = marks.updateMarkCategory({ markId: 'm_plain', category: 'rare' });
  assert.equal(res.ok, true);
  assert.equal(res.cardId, null);
  const row = db.prepare('SELECT category FROM paper_marks WHERE id = ?').get('m_plain');
  assert.equal(row.category, 'rare');
});
