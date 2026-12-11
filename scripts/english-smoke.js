'use strict';
/**
 * 英语学习插件冒烟脚本（M0/M1 验收）。
 *
 * 用法：
 *   ELECTRON_RUN_AS_NODE=1 npx --no-install electron scripts/english-smoke.js \
 *     --root .tmp/verify-plugin-root [--import test/fixtures/english-8col-sample.csv] [--review]
 *
 * 只读写 --root 指定的插件根，用于在开发机上复现“安装-建表-导入-复习”全链路。
 */

const path = require('path');
const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const dataDir = require('../src/main/english/dataDir.js');
const doctor = require('../src/main/english/doctor.js');
const translationReview = require('../src/main/translationReview.js');

function arg(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  return process.argv[index + 1] || fallback;
}

const root = path.resolve(arg('root', path.join(__dirname, '..', '.tmp', 'verify-plugin-root')));
const store = createPluginDataStore({ pluginRoot: root });
dataDir.attach({ pluginDataStore: store });
translationReview.attach({ pluginDataStore: store });
doctor.attach({
  pluginDataStore: store,
  ensureSchema: (db) => translationReview.ensureSchema(db),
  bundledRoot: path.join(__dirname, '..', 'plugins'),
  getReadSource: () => translationReview.getReadSource(),
});

console.log('[root]', root);
const before = doctor.selfCheck();
console.log('[before]', before.state, before.items.map((item) => item.code).join(',') || '-');

const init = translationReview.initPluginData();
console.log('[init]', JSON.stringify(init));

const after = doctor.selfCheck();
console.log('[after]', after.state, 'tables=' + (after.database.tables.join(',') || '-'));
console.log('[dirs]', after.dirs.pluginDir);

if (process.argv.includes('--import')) {
  const file = path.resolve(arg('import'));
  const result = translationReview.importFile(file);
  console.log('[import]', JSON.stringify(result));
  console.log('[stats]', JSON.stringify(translationReview.getStats()));
  console.log('[categories]', JSON.stringify(translationReview.getCategoryStats()));
  const queue = translationReview.getQueue({ newLimit: 5 });
  console.log('[queue]', queue.cards.length, JSON.stringify(queue.counts));
  if (process.argv.includes('--review') && queue.cards.length) {
    const card = queue.cards[0];
    const review = translationReview.submitReview({ cardId: card.id, userAnswer: card.answer_en, durationMs: 1200 });
    console.log('[review]', JSON.stringify({ rating: review.rating, score: review.grade?.score, state: review.state }));
    console.log('[wrongBook]', translationReview.getWrongBook().length);
  }
}

store.closeAll();
process.exit(0);