'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('tree-db-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');

fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const treeService = require('../src/main/english/practice/treeService.js');
const sentenceService = require('../src/main/english/practice/sentenceService.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
translationReview.importFile(path.join(__dirname, 'fixtures', 'english-phrase-119.csv'));

const db = store.openDatabase('english-learning', 'english-learning.db');
treeService.attach({ getDb: () => db });
sentenceService.attach({
  getDb: () => db,
  getPracticeCard: (cardId) => translationReview.getPracticeCard(cardId),
  aiStatus: () => ({ available: false }),
});

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

test('关系树三分支与 5 分钟缓存', () => {
  const card = translationReview.listPracticeCards({})[0];
  assert.ok(card);
  const first = treeService.getRelations({ cardId: card.id });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.cached, undefined);
  assert.ok(Array.isArray(first.tree.branches));
  assert.equal(first.tree.branches.length, 3);

  const second = treeService.getRelations({ cardId: card.id });
  assert.equal(second.cached, true);
  treeService.clearCache();
  const third = treeService.getRelations({ cardId: card.id });
  assert.equal(third.cached, undefined);
});

test('无 focus 的旧卡不生成关系树', () => {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO translation_cards (id, deck_id, prompt_zh, answer_en, due_at, legacy)
    VALUES (?, ?, ?, ?, ?, 1)
  `).run('legacy-tree', 'old-deck', '中文题面', 'English answer', now);
  const result = treeService.getRelations({ cardId: 'legacy-tree' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-TREE-001');
});

test('长难句规则兜底并缓存，不写复习记录', async () => {
  const card = translationReview.listPracticeCards({})[1];
  const before = db.prepare('SELECT COUNT(*) AS n FROM translation_reviews').get().n;

  const first = await sentenceService.breakdown({ cardId: card.id });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.mode, 'rule');
  assert.ok(first.parse.main);

  const second = await sentenceService.breakdown({ cardId: card.id });
  assert.equal(second.mode, 'cache');

  const after = db.prepare('SELECT COUNT(*) AS n FROM translation_reviews').get().n;
  assert.equal(after, before);
  const cached = db.prepare('SELECT COUNT(*) AS n FROM sentence_parses').get().n;
  assert.ok(cached >= 1);
});

test('超长例句返回 E-BREAK-001', async () => {
  const result = await sentenceService.breakdown({ cardId: 'x', example: 'a'.repeat(500) });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-BREAK-001');
});