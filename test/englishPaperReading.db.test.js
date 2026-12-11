'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('paper-reading-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');

fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const importService = require('../src/main/english/paper/importService.js');
const reader = require('../src/main/english/paper/reader.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();

const db = store.openDatabase('english-learning', 'english-learning.db');
importService.attach({ getDb: () => db });
reader.attach({ getDb: () => db });

const docx = 'C:/Users/Li_13/Downloads/翻译对应考点速览.docx';

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

test('导入试卷：结构提取落库并返回 partial/ready', async () => {
  const result = await importService.importPaper({ filePath: docx, title: 'P1 验证卷' });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.ok(result.paperId);
  assert.ok(result.paragraphs > 0);
  assert.equal(Number(db.pragma('user_version', { simple: true })), 4);

  const row = db.prepare('SELECT * FROM paper_documents WHERE id = ?').get(result.paperId);
  assert.equal(row.title, 'P1 验证卷');
  assert.ok(['ready', 'partial'].includes(row.extract_status));
  assert.ok(row.source_hash);
});

test('重复导入需确认且不写入新行', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM paper_documents').get().n;
  const result = await importService.importPaper({ filePath: docx, title: '副本' });
  assert.equal(result.success, false);
  assert.equal(result.needConfirm, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM paper_documents').get().n, before);
});

test('overview 只返回块目录，block 按游标分页', async () => {
  const paper = db.prepare('SELECT id FROM paper_documents ORDER BY created_at DESC LIMIT 1').get();
  const overview = reader.overview({ paperId: paper.id });
  assert.equal(overview.ok, true);
  assert.ok(Array.isArray(overview.blocks));
  assert.ok(overview.sectionCounts.length >= 1);

  const first = reader.block({ paperId: paper.id, section: 'reading', cursor: 0, limit: 40 });
  assert.equal(first.ok, true);
  assert.ok(first.paragraphs.length <= 40);
  assert.ok(first.total >= first.paragraphs.length);
  if (first.hasMore) assert.ok(first.nextCursor > 0);
});

test('审查列表与重提取不改段落 id/text/idx', () => {
  const paper = db.prepare('SELECT id FROM paper_documents LIMIT 1').get();
  const before = db.prepare('SELECT id, idx, text FROM paper_paragraphs WHERE paper_id = ? ORDER BY idx').all(paper.id);
  const review = reader.reviewList({ paperId: paper.id });
  assert.equal(review.ok, true);
  assert.ok(Array.isArray(review.items));

  const result = importService.reExtract({ paperId: paper.id });
  assert.equal(result.ok, true);
  const after = db.prepare('SELECT id, idx, text FROM paper_paragraphs WHERE paper_id = ? ORDER BY idx').all(paper.id);
  assert.deepEqual(after, before);
});