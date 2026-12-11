'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('mark-delete-');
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
function addMark(id, paperId, paragraphId, text, cardId) {
  db.prepare(`INSERT INTO paper_marks
    (id,paper_id,paragraph_id,start_offset,end_offset,text,category,card_id,created_at,mark_kind,is_deleted)
    VALUES (?,?,?,0,5,?,'new',?,?,'word',0)`)
    .run(id, paperId, paragraphId, text, cardId, now);
}

addPaper('paper_a', 'A卷');
addPaper('paper_b', 'B卷');
addParagraph('paper_a', 'pa1', 'The dopamine effect is strong.');
addParagraph('paper_b', 'pb1', 'Another dopamine result.');
addCard('card_shared', 'dopamine');
addCard('card_solo', 'solo');
addMark('m_a', 'paper_a', 'pa1', 'dopamine', 'card_shared');
addMark('m_b', 'paper_b', 'pb1', 'dopamine', 'card_shared');
addMark('m_solo', 'paper_a', 'pa1', 'solo', 'card_solo');

function cardCount() {
  return translationReview.listCards({ limit: 100 }).length;
}

test('markedWords：返回跨卷已标记词（去重）', () => {
  const result = marks.markedWords();
  assert.equal(result.ok, true);
  assert.deepEqual(result.words.slice().sort(), ['dopamine', 'solo']);
});

test('removeMark：词仍被其它卷标记引用时保留卡片', () => {
  const result = marks.removeMark({ markId: 'm_a' });
  assert.equal(result.ok, true);
  assert.equal(result.cardRemoved, false);
  const card = db.prepare('SELECT deleted_at FROM translation_cards WHERE id = ?').get('card_shared');
  assert.ok(!card.deleted_at);
});

test('removeMark：最后一个标记删除时联动删卡并从词库消失', () => {
  const result = marks.removeMark({ markId: 'm_b' });
  assert.equal(result.ok, true);
  assert.equal(result.cardRemoved, true);
  const card = db.prepare('SELECT deleted_at FROM translation_cards WHERE id = ?').get('card_shared');
  assert.ok(card.deleted_at);
  assert.ok(!translationReview.listCards({ limit: 100 }).some((c) => c.id === 'card_shared'));
  assert.equal(cardCount(), 1);
});

test('removeMark：独占卡片删除标记即删卡', () => {
  const result = marks.removeMark({ markId: 'm_solo' });
  assert.equal(result.cardRemoved, true);
  assert.equal(cardCount(), 0);
});