'use strict';
/**
 * 卡片编辑：hint_zh（释义）与 prompt_zh（例句译文）是两列，编辑一次不能互相覆盖。
 * 旧实现 updateCard 把同一个 meaning 同时写进两列，用户改个释义就把例句中文冲掉了。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('card-edit-');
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

const now = '2026-12-05T00:00:00.000Z';

db.prepare(`
  INSERT INTO translation_cards
    (id, deck_id, source_no, prompt_zh, hint_zh, answer_en, focus_en, focus_blocks, due_at,
     card_kind, primary_category, extraction_status, state, created_at, updated_at)
  VALUES ('card_edit', 'deck_edit', 1, ?, ?, ?, ?, ?, '2099-01-01T00:00:00.000Z',
     'word', 'new', 'ready', 0, ?, ?)
`).run(
  '他因为打破窗户而被训斥。',
  'v. 责骂',
  'His mother scolded him for breaking the window.',
  'scold',
  JSON.stringify(['scold']),
  now,
  now,
);

function readCard() {
  return db.prepare('SELECT hint_zh, prompt_zh, answer_en, pitfall FROM translation_cards WHERE id = ?').get('card_edit');
}

test('改释义不会覆盖例句中文', () => {
  const before = readCard();
  assert.equal(before.hint_zh, 'v. 责骂');
  assert.equal(before.prompt_zh, '他因为打破窗户而被训斥。');

  const res = translationReview.updateCard({ cardId: 'card_edit', hintZh: 'v. 训斥,责骂' });
  assert.equal(res.ok, true, JSON.stringify(res));
  const after = readCard();
  assert.equal(after.hint_zh, 'v. 训斥,责骂');
  assert.equal(after.prompt_zh, '他因为打破窗户而被训斥。', 'prompt_zh 必须保持例句译文');
});

test('显式传 exampleZh 才改例句中文', () => {
  const res = translationReview.updateCard({
    cardId: 'card_edit',
    hintZh: 'v. 训斥,责骂',
    exampleZh: '他妈妈因为他打破窗户而训斥了他。',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  const after = readCard();
  assert.equal(after.hint_zh, 'v. 训斥,责骂');
  assert.equal(after.prompt_zh, '他妈妈因为他打破窗户而训斥了他。');
});

test('改例句时同步例句库主例句，并带上例句中文', () => {
  db.prepare(`
    INSERT INTO paper_examples
      (id, card_id, focus_key, text, text_hash, is_primary, origin, source_label,
       source_refs_json, appear_count, truncated, provenance_status, is_deleted, created_at, updated_at)
    VALUES ('pex_edit', 'card_edit', 'scold', ?, 'hash-old', 1, 'manual', '',
       '[]', 1, 0, 'unknown', 0, ?, ?)
  `).run('His mother scolded him for breaking the window.', now, now);

  const res = translationReview.updateCard({
    cardId: 'card_edit',
    hintZh: 'v. 训斥,责骂',
    exampleEn: 'His mother scolded him for breaking the window again.',
    exampleZh: '他妈妈因为他又一次打破窗户而训斥了他。',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  const example = db.prepare('SELECT text, translation FROM paper_examples WHERE id = ?').get('pex_edit');
  assert.equal(example.text, 'His mother scolded him for breaking the window again.');
  assert.equal(example.translation, '他妈妈因为他又一次打破窗户而训斥了他。');
});

test('可编辑音标/标签/近义答案/释义补充/展示形，并跨视图读取一致', () => {
  db.prepare(`UPDATE translation_cards SET tag = '旧标签', tag_list = '["旧标签","四级"]', accepted_answers = '["shine"]' WHERE id = ?`).run('card_edit');

  const res = translationReview.updateCard({
    cardId: 'card_edit',
    hintZh: 'v. 责骂',
    pron: 'skəʊld',
    tag: '写作核心',
    acceptedAnswers: ['scold', 'chide', 'tell off'],
    hintNote: '常与 for 连用',
    displayEn: 'Scold',
  });
  assert.equal(res.ok, true, JSON.stringify(res));

  const row = db.prepare('SELECT pron, tag, tag_list, accepted_answers, hint_note, display_en FROM translation_cards WHERE id = ?').get('card_edit');
  assert.equal(row.pron, '/skəʊld/', '音标应被规整成 /.../');
  assert.equal(row.tag, '写作核心');
  const tagList = JSON.parse(row.tag_list);
  assert.ok(tagList.includes('写作核心') && tagList.includes('旧标签'), '改标签应保留旧标签'); 
  const accepted = JSON.parse(row.accepted_answers);
  assert.deepEqual(accepted, ['chide', 'tell off'], 'accepted 去掉与目标词相同的 scold');
  assert.equal(row.hint_note, '常与 for 连用');
  assert.equal(row.display_en, 'Scold');

  // 只改释义时，其它新字段不应被覆盖
  const res2 = translationReview.updateCard({ cardId: 'card_edit', hintZh: 'v. 斥责' });
  assert.equal(res2.ok, true);
  const row2 = db.prepare('SELECT pron, tag, accepted_answers, hint_note, display_en FROM translation_cards WHERE id = ?').get('card_edit');
  assert.equal(row2.pron, '/skəʊld/');
  assert.equal(row2.tag, '写作核心');
  assert.equal(row2.display_en, 'Scold');
  assert.equal(row2.hint_note, '常与 for 连用');
  assert.equal(row2.accepted_answers, row.accepted_answers);
});
