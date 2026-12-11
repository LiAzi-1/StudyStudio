'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('template-db-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');

fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const templateService = require('../src/main/english/practice/templateService.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
translationReview.importFile(path.join(__dirname, 'fixtures', 'english-phrase-119.csv'));

const db = store.openDatabase('english-learning', 'english-learning.db');
templateService.attach({ getDb: () => db });

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

test('内置模板随服务初始化，可列出且不可删除', () => {
  const templates = templateService.listTemplates({});
  assert.ok(templates.length >= 3);
  const builtin = templates.find((item) => item.isBuiltin === 1);
  assert.ok(builtin);
  const archived = templateService.archiveTemplate({ id: builtin.id, confirm: true });
  assert.equal(archived.ok, false);
  assert.equal(archived.code, 'E-TPL-003');
});

test('模板校验拒绝 prompt 阶段答案字段与重名', () => {
  const bad = templateService.saveTemplate({
    name: '非法模板',
    frontFields: [{ source: 'focus_en', stage: 'prompt' }],
    questionTypes: { write: true },
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.includes('E-TPL-002'));

  const first = templateService.saveTemplate({
    name: '自定义模板',
    frontFields: [{ source: 'hint_zh', stage: 'prompt' }],
    backFields: [{ source: 'focus_en', stage: 'result' }],
    questionTypes: { write: true, spell: true },
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  const duplicate = templateService.saveTemplate({
    name: '自定义模板',
    frontFields: [{ source: 'hint_zh', stage: 'prompt' }],
    questionTypes: { write: true, spell: true },
  });
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.errors.includes('E-TPL-001'));
});

test('模板保存版本递增', () => {
  const created = templateService.saveTemplate({
    name: '版本模板',
    frontFields: [{ source: 'hint_zh', stage: 'prompt' }],
    backFields: [{ source: 'focus_en', stage: 'result' }],
    questionTypes: { write: true, spell: true },
  });
  assert.equal(created.ok, true);
  assert.equal(created.template.version, 1);
  const updated = templateService.saveTemplate({
    id: created.template.id,
    name: '版本模板 v2',
    frontFields: [{ source: 'hint_zh', stage: 'prompt' }],
    backFields: [{ source: 'focus_en', stage: 'result' }],
    questionTypes: { write: true, spell: true },
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.template.version, 2);
});

test('套用模板只写 template_id/snapshot，不覆盖附注与考点字段', () => {
  const deck = translationReview.listDecks()[0];
  assert.ok(deck);
  const cards = translationReview.listCards({ deckId: deck.id, limit: 3 });
  assert.ok(cards.length > 0);
  const target = cards[0];
  db.prepare('UPDATE translation_cards SET note = ?, note_source = ? WHERE id = ?').run('我的笔记', 'user', target.id);
  const before = db.prepare('SELECT focus_en, focus_blocks, accepted_answers, hint_zh, note FROM translation_cards WHERE id = ?').get(target.id);

  const created = templateService.saveTemplate({
    name: '套用模板',
    frontFields: [{ source: 'hint_zh', stage: 'prompt' }],
    backFields: [{ source: 'focus_en', stage: 'result' }],
    questionTypes: { write: true, spell: true },
  });
  assert.equal(created.ok, true);

  const preview = templateService.previewApply({ templateId: created.template.id, scope: 'deck', deckId: deck.id });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.ok(preview.preview.affected > 0);
  assert.equal(preview.preview.noteSafe, true);

  const applied = templateService.applyTemplate({
    applyToken: preview.applyToken,
    confirm: true,
    confirmText: '套用模板',
    scope: 'deck',
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.ok(applied.affected > 0);

  const after = db.prepare('SELECT focus_en, focus_blocks, accepted_answers, hint_zh, note, template_id, template_snapshot FROM translation_cards WHERE id = ?').get(target.id);
  assert.deepEqual(
    { focus_en: after.focus_en, focus_blocks: after.focus_blocks, accepted_answers: after.accepted_answers, hint_zh: after.hint_zh, note: after.note },
    { focus_en: before.focus_en, focus_blocks: before.focus_blocks, accepted_answers: before.accepted_answers, hint_zh: before.hint_zh, note: before.note },
  );
  assert.equal(after.template_id, created.template.id);
  assert.ok(after.template_snapshot);

  const rolled = templateService.rollbackApply({ applyId: applied.applyId, confirm: true });
  assert.equal(rolled.ok, true, JSON.stringify(rolled));
  const restored = db.prepare('SELECT template_id FROM translation_cards WHERE id = ?').get(target.id);
  assert.equal(restored.template_id, null);
});

test('预览后模板变更使 applyToken 失效', () => {
  const deck = translationReview.listDecks()[0];
  const created = templateService.saveTemplate({
    name: '失效模板',
    frontFields: [{ source: 'hint_zh', stage: 'prompt' }],
    questionTypes: { write: true, spell: true },
  });
  const preview = templateService.previewApply({ templateId: created.template.id, scope: 'deck', deckId: deck.id });
  assert.equal(preview.ok, true);
  templateService.saveTemplate({
    id: created.template.id,
    name: '失效模板 v2',
    frontFields: [{ source: 'hint_zh', stage: 'prompt' }],
    questionTypes: { write: true, spell: true },
  });
  const applied = templateService.applyTemplate({
    applyToken: preview.applyToken,
    confirm: true,
    confirmText: '失效模板',
    scope: 'deck',
  });
  assert.equal(applied.ok, false);
  assert.equal(applied.code, 'E-TPL-004');
});