'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('writing-marks-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const writing = require('../src/main/english/writing/service.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
writing.attach({ getDb: () => db });

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

function countCards() {
  return db.prepare("SELECT COUNT(*) AS n FROM translation_cards WHERE COALESCE(deleted_at, '') = ''").get().n;
}

test('标记写作词汇：建卡为写作词汇、立即进积累本、记录出处', () => {
  const result = writing.addWord({
    focusEn: 'sober reflection',
    hintZh: '冷静的反思',
    exampleEn: 'Yet the louder the praise, the greater the need for sober reflection.',
    essayRef: '社会变迁·快递业范文',
    sentenceLabel: '第二段·让步句',
  });
  assert.equal(result.ok, true);
  assert.ok(result.cardId);
  assert.equal(result.starred, true);

  const card = db.prepare('SELECT * FROM translation_cards WHERE id = ?').get(result.cardId);
  assert.equal(card.primary_category, 'writing');
  assert.equal(card.source_type, 'writing');
  assert.ok(card.starred_at, '建卡即星标，进积累本');
  assert.match(card.source_ref, /社会变迁·快递业范文/);

  const mark = db.prepare('SELECT * FROM writing_marks WHERE id = ?').get(result.markId);
  assert.equal(mark.essay_ref, '社会变迁·快递业范文');
  assert.equal(mark.sentence_label, '第二段·让步句');
  assert.equal(mark.card_id, result.cardId);
});

test('同词不同作文：复用同一张卡，出处各自记录', () => {
  const first = writing.addWord({
    focusEn: 'relentless pursuit',
    hintZh: '永无止境的追求',
    exampleEn: 'Yet the relentless pursuit of ever greater speed and scale is turning these benefits into burdens.',
    essayRef: '社会变迁·快递业范文',
    sentenceLabel: '第二段·转折句',
  });
  const second = writing.addWord({
    focusEn: 'Relentless Pursuit',
    hintZh: '永无止境的追求',
    exampleEn: 'The relentless pursuit of growth does not erode the conditions it depends on.',
    essayRef: '能力·自律范文',
    sentenceLabel: '第二段·中心句',
  });
  assert.equal(second.ok, true);
  assert.equal(second.cardId, first.cardId, '同词复用一张卡');

  const cards = db.prepare("SELECT COUNT(*) AS n FROM translation_cards WHERE lower(focus_en) = lower('relentless pursuit') AND COALESCE(deleted_at, '') = ''").get().n;
  assert.equal(cards, 1);
  const marks = db.prepare('SELECT COUNT(*) AS n FROM writing_marks WHERE card_id = ? AND is_deleted = 0').get(first.cardId).n;
  assert.equal(marks, 2, '两个出处各一条标记');
});

test('重复标记同词同处：不重复插入', () => {
  const first = writing.addWord({
    focusEn: 'strip people of the capacity',
    hintZh: '剥夺……的能力',
    exampleEn: 'It may gradually strip people of the capacity to think and act for themselves.',
    essayRef: '社会变迁·快递业范文',
    sentenceLabel: '第二段·深化句',
  });
  const again = writing.addWord({
    focusEn: 'strip people of the capacity',
    hintZh: '剥夺……的能力',
    exampleEn: 'It may gradually strip people of the capacity to think and act for themselves.',
    essayRef: '社会变迁·快递业范文',
    sentenceLabel: '第二段·深化句',
  });
  assert.equal(again.duplicateMark, true);
  assert.equal(again.markId, first.markId);
  const marks = db.prepare("SELECT COUNT(*) AS n FROM writing_marks WHERE lower(focus_en) = lower('strip people of the capacity') AND is_deleted = 0").get().n;
  assert.equal(marks, 1);
});

test('缺中文释义拒绝建卡', () => {
  const before = countCards();
  const result = writing.addWord({ focusEn: 'sober reflection', exampleEn: 'x y z' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-WR-002');
  assert.equal(countCards(), before);
});

test('取消标记：仍被其它出处引用则保留卡，最后一条删除才软删卡', () => {
  const marks = db.prepare("SELECT * FROM writing_marks WHERE lower(focus_en) = lower('relentless pursuit') AND is_deleted = 0 ORDER BY created_at ASC").all();
  assert.equal(marks.length, 2);
  const [first, second] = marks;

  const keep = writing.removeWord({ markId: first.id });
  assert.equal(keep.ok, true);
  assert.equal(keep.cardRemoved, false, '仍有另一处引用，保留卡');
  const cardStill = db.prepare('SELECT deleted_at FROM translation_cards WHERE id = ?').get(first.card_id);
  assert.ok(!cardStill.deleted_at, '卡未删除');

  const drop = writing.removeWord({ markId: second.id });
  assert.equal(drop.ok, true);
  assert.equal(drop.cardRemoved, true, '无引用后软删卡');
  const cardGone = db.prepare('SELECT deleted_at FROM translation_cards WHERE id = ?').get(second.card_id);
  assert.ok(cardGone.deleted_at, '卡已软删');
});

test('listMarks 返回标记与出处、星标状态', () => {
  const result = writing.listMarks();
  assert.equal(result.ok, true);
  assert.ok(Array.isArray(result.marks));
  const sober = result.marks.find((item) => item.focusEn === 'sober reflection');
  assert.ok(sober);
  assert.equal(sober.essayRef, '社会变迁·快递业范文');
  assert.equal(sober.starred, true);
});