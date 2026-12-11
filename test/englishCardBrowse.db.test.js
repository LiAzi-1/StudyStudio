'use strict';
/**
 * 词库浏览分页与搜索：4400 张卡的词库一次只加载一页，
 * 搜索必须走后端，否则只能搜到已加载的那几百张。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('card-browse-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);

test.after(() => { try { store.closeAll(); } catch { /* 忽略 */ } });

const now = '2026-12-03T00:00:00.000Z';

function seed() {
  const ins = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, source_no, prompt_zh, answer_en, focus_en, focus_blocks, due_at,
       card_kind, primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, 'deck_page', ?, ?, ?, ?, ?, '2099-01-01T00:00:00.000Z', 'word', ?, 'ready', 0, ?, ?)
  `);
  const run = db.transaction(() => {
    for (let i = 1; i <= 5; i += 1) {
      const word = `term${i}`;
      ins.run(`card_p${i}`, i, `释义${i}`, word, word, JSON.stringify([word]), i <= 2 ? 'new' : 'rare', now, now);
    }
    // 一张只靠 tag 命中的卡，验证关键词能搜到标签
    ins.run('card_tag', 6, '一条释义', 'tagged', 'tagged', '["tagged"]', 'writing', now, now);
    db.prepare("UPDATE translation_cards SET tag = '经济类' WHERE id = 'card_tag'").run();
  });
  run();
}
seed();

test('listCardsPage：分页返回当页卡片与总数', () => {
  const first = translationReview.listCardsPage({ deckId: 'deck_page', limit: 2, offset: 0 });
  assert.equal(first.total, 6);
  assert.equal(first.cards.length, 2);
  assert.equal(first.cards[0].id, 'card_p1');

  const second = translationReview.listCardsPage({ deckId: 'deck_page', limit: 2, offset: 2 });
  assert.equal(second.total, 6);
  assert.deepEqual(second.cards.map((card) => card.id), ['card_p3', 'card_p4']);

  const beyond = translationReview.listCardsPage({ deckId: 'deck_page', limit: 2, offset: 99 });
  assert.equal(beyond.cards.length, 0);
  assert.equal(beyond.total, 6, '越界页仍应返回总数，前端据此停止加载');
});

test('listCardsPage：关键词在后端过滤，能搜到未加载的后段卡片', () => {
  const page = translationReview.listCardsPage({ deckId: 'deck_page', keyword: 'term5', limit: 200 });
  assert.equal(page.total, 1);
  assert.equal(page.cards[0].id, 'card_p5');

  const byMeaning = translationReview.listCardsPage({ deckId: 'deck_page', keyword: '释义3', limit: 200 });
  assert.equal(byMeaning.total, 1);
  assert.equal(byMeaning.cards[0].id, 'card_p3');

  const byTag = translationReview.listCardsPage({ deckId: 'deck_page', keyword: '经济类', limit: 200 });
  assert.equal(byTag.total, 1);
  assert.equal(byTag.cards[0].id, 'card_tag');
});

test('listCardsPage：分类过滤与总数一致', () => {
  const page = translationReview.listCardsPage({ deckId: 'deck_page', category: 'rare', limit: 200 });
  assert.equal(page.total, 3);
  assert.deepEqual(page.cards.map((card) => card.id).sort(), ['card_p3', 'card_p4', 'card_p5']);
});

test('listCards：offset 生效，limit 仍受 2000 上限保护', () => {
  const page = translationReview.listCards({ deckId: 'deck_page', limit: 2, offset: 4 });
  assert.deepEqual(page.map((card) => card.id), ['card_p5', 'card_tag']);
  const capped = translationReview.listCards({ deckId: 'deck_page', limit: 99999 });
  assert.equal(capped.length, 6);
});
