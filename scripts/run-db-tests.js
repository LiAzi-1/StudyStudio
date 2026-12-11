'use strict';
/**
 * better-sqlite3 是为 Electron 的 Node ABI 编译的，直接 `node --test` 会报 NODE_MODULE_VERSION 不匹配。
 * 这里用 `ELECTRON_RUN_AS_NODE=1 electron --test` 运行数据层用例，跨平台（Windows / macOS / Linux）一致。
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const electronPath = require('electron');
const files = [
  'test/databaseBackup.test.js',
  'test/practiceRecords.test.js',
  'test/migrations.test.js',
  'test/notes.test.js',
  'test/sync.test.js',
  'test/englishPhraseDb.test.js',
  'test/englishPracticeService.db.test.js',
  'test/englishCardTemplate.db.test.js',
  'test/englishRatingNote.db.test.js',
  'test/englishPracticeTree.db.test.js',
  'test/englishPaperMigration.db.test.js',
  'test/englishPaperP2.db.test.js',
  'test/englishPaperSentence.db.test.js',
  'test/englishPaperExamples.db.test.js',
  'test/englishPaperReading.db.test.js',
  'test/englishPaperMarkKindFix.db.test.js',
  'test/englishQuizSchema.db.test.js',
  'test/englishQuizSession.db.test.js',
  'test/englishQuizPool.db.test.js',
  'test/englishWordBank.db.test.js',
  'test/englishCardBrowse.db.test.js',
  'test/englishCardEdit.db.test.js',
  'test/englishAiImportCommit.db.test.js',
  'test/englishPaperAnswer.db.test.js',
  'test/englishPaperMarkDelete.db.test.js',
  'test/englishWritingMarks.db.test.js',
  'test/englishWritingTemplateImport.db.test.js',
].map((file) => path.resolve(__dirname, '..', file));

const result = spawnSync(electronPath, ['--test', '--test-concurrency=1', ...files], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  timeout: 180000,
});

process.exit(typeof result.status === 'number' ? result.status : 1);