'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('rating-note-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');

fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const ratingService = require('../src/main/english/practice/ratingService.js');
const noteService = require('../src/main/english/practice/noteService.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
translationReview.importFile(path.join(__dirname, 'fixtures', 'english-phrase-119.csv'));

const db = store.openDatabase('english-learning', 'english-learning.db');
ratingService.attach({ getDb: () => db });
noteService.attach({ getDb: () => db });

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

function completeOneCard(index) {
  const card = translationReview.listPracticeCards({})[index];
  transcript = card;
  translationReview.submitReview({ cardId: card.id, userAnswer: card.focusEn, questionType: 'write' });
  const done = translationReview.submitReview({ cardId: card.id, userAnswer: card.focusEn, questionType: 'spell' });
  assert.equal(done.stage, 'done');
  return card;
}

let transcript = null;

test('D5 完成写入自动档快照', () => {
  const card = completeOneCard(0);
  const session = db.prepare('SELECT auto_snapshot FROM card_sessions WHERE card_id = ? ORDER BY closed_at DESC LIMIT 1').get(card.id);
  assert.ok(session.auto_snapshot);
  const snapshot = JSON.parse(session.auto_snapshot);
  assert.ok([1, 2, 3, 4].includes(snapshot.rating));
  assert.ok(snapshot.dueAt);
});

test('改判 24h 内可用，第 3 次被拒；撤回恢复自动档', () => {
  const card = transcript;
  const first = ratingService.overrideRating({ cardId: card.id, newRating: 2, confirm: true });
  assert.equal(first.ok, true, JSON.stringify(first));
  const second = ratingService.overrideRating({ cardId: card.id, newRating: 3, confirm: true });
  assert.equal(second.ok, true, JSON.stringify(second));
  const third = ratingService.overrideRating({ cardId: card.id, newRating: 4, confirm: true });
  assert.equal(third.ok, false);
  assert.equal(third.code, 'E-REV-102');
  const undone = ratingService.undoOverride({ overrideId: second.overrideId, confirm: true });
  assert.equal(undone.ok, true, JSON.stringify(undone));
  const stats = ratingService.getOverrideStats({ cardId: card.id });
  assert.equal(stats.total, 2);
  assert.equal(stats.active, 1);
});

test('超过 24 小时拒绝改判', () => {
  const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  db.prepare('UPDATE card_sessions SET closed_at = ? WHERE card_id = ?').run(old, transcript.id);
  const result = ratingService.overrideRating({ cardId: transcript.id, newRating: 3, confirm: true });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-REV-101');
});

test('附注写入与重建前归档', () => {
  const card = transcript;
  const set = noteService.setNote({ cardId: card.id, note: '这条要重点复习', source: 'user' });
  assert.equal(set.ok, true);
  const read = noteService.getNote({ cardId: card.id });
  assert.equal(read.note, '这条要重点复习');

  const archived = noteService.archiveNotesForRebuild();
  assert.ok(archived.archived >= 1);
  const orphans = noteService.listOrphans({});
  assert.ok(orphans.some((item) => item.note === '这条要重点复习'));

  const rebuilt = translationReview.rebuildLibrary({ confirm: true });
  assert.equal(rebuilt.success, true, rebuilt.message);
  const after = noteService.listOrphans({});
  assert.ok(after.some((item) => item.note === '这条要重点复习'));
});