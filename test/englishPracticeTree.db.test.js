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

test('关系树四分支与 5 分钟缓存', () => {
  const card = translationReview.listPracticeCards({})[0];
  assert.ok(card);
  const first = treeService.getRelations({ cardId: card.id });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.cached, undefined);
  assert.ok(Array.isArray(first.tree.branches));
  // 记忆树固定四分支：同根词 / 可替换表达 / 短语搭配 / 易混词
  assert.equal(first.tree.branches.length, 4);
  assert.deepEqual(
    first.tree.branches.map((b) => b.type),
    ['kin', 'variant', 'phrase', 'confusable'],
  );

  const second = treeService.getRelations({ cardId: card.id });
  assert.equal(second.cached, true);
  treeService.clearCache();
  const third = treeService.getRelations({ cardId: card.id });
  assert.equal(third.cached, undefined);
});

test('preview 模式只建树不写缓存、不落拓展词', () => {
  treeService.clearCache();
  const card = translationReview.listPracticeCards({})[0];
  assert.ok(card);

  const extensionsBefore = db
    .prepare('SELECT COUNT(*) AS n FROM translation_cards WHERE COALESCE(is_extension, 0) = 1')
    .get().n;

  const preview = treeService.getRelations({ cardId: card.id, preview: true });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.preview, true);
  // 预览不走缓存语义：既不是命中缓存，也不会写入缓存
  assert.equal(preview.cached, undefined);
  assert.ok(Array.isArray(preview.tree.branches));
  assert.equal(preview.tree.branches.length, 4);

  // 预览后主缓存仍应为空——正式调用才会写缓存
  const after = treeService.getRelations({ cardId: card.id });
  assert.equal(after.cached, undefined, '预览不应写入主缓存');

  const extensionsAfter = db
    .prepare('SELECT COUNT(*) AS n FROM translation_cards WHERE COALESCE(is_extension, 0) = 1')
    .get().n;
  assert.equal(extensionsAfter, extensionsBefore, '预览不应写入拓展词');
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