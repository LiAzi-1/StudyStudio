'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

test('观看页文案不再出现“空格…上一张”', () => {
  const source = read('src/renderer/pages/TranslationReview.jsx');
  const hits = [...source.matchAll(/空格[^\n]{0,8}上一张/g)].map((match) => match[0]);
  assert.deepEqual(hits, []);
  assert.ok(/Enter 下一张、Shift\+Enter 上一张/.test(source));
});

test('paper 迁移模块隔离：不写复习/练习记录表', () => {
  const source = read('src/main/english/paper/migrate.js');
  assert.ok(!/INSERT INTO translation_reviews/i.test(source));
  assert.ok(!/INSERT INTO practice_records/i.test(source));
  assert.ok(!/INSERT INTO card_sessions/i.test(source));
  assert.ok(/function migrateV4/.test(source));
  assert.ok(/function rollbackBackfill/.test(source));
});

test('试卷答案入口不暴露，paper_questions 本期不建表', () => {
  const renderer = read('src/renderer/pages/TranslationReview.jsx');
  assert.ok(!/答案录入|参考答案录入/.test(renderer));
  const migration = read('src/main/english/paper/migrate.js');
  assert.ok(!/CREATE TABLE IF NOT EXISTS paper_questions/.test(migration));
});

test('E-PAPER 文案不含绝对路径或堆栈', () => {
  const source = read('src/main/english/errors.js');
  const start = source.indexOf("'E-PAPER-101'");
  const end = source.indexOf("'E-PAPER-803'") + 1;
  const block = source.slice(start, end);
  assert.ok(block.length > 0);
  assert.ok(!/[A-Za-z]:[\\/]|\/Users\//.test(block));
});
test('reader 分页查询带 LIMIT，不无界返回正文', () => {
  const source = read('src/main/english/paper/reader.js');
  const limits = (source.match(/LIMIT \?/g) || []).length;
  assert.ok(limits >= 1, `LIMIT ? 次数=${limits}`);
  assert.ok(/LIMIT 200/.test(source));
  assert.ok(!/SELECT \* FROM paper_paragraphs WHERE paper_id = \?\s*`/.test(source));
});

test('main 注册 paper IPC，preload 暴露 5 个阅读方法', () => {
  const main = read('main.js');
  assert.ok(main.includes('paper/ipc.js'));
  assert.ok(/paper\/ipc\.js["']\)\.register\(\{[\s\S]{0,120}ipcMain/.test(main));
  const preload = read('preload.js');
  for (const name of ['overview', 'block', 'reviewList', 'reviewUpdate', 'reExtract']) {
    assert.ok(preload.includes(`${name}: (payload)`), name);
  }
});

test('paper IPC 注册阅读与答案解析通道', () => {
  const source = read('src/main/english/paper/ipc.js');
  assert.ok(source.includes("'paper:overview'"));
  assert.ok(source.includes("'paper:block'"));
  assert.ok(source.includes("'paper:answers'"));
  assert.ok(source.includes("'paper:answerImportPath'"));
  assert.ok(source.includes("'paper:answerExampleRepair'"));
  assert.ok(/answerImport\.attach/.test(source));
});
test('文件夹命名唯一来源：真题卷 · 字面量只在 decks.js 与测试', () => {
  const files = [
    'src/main/english/paper/papers.js',
    'src/main/english/paper/marks.js',
    'src/main/english/paper/reader.js',
    'src/main/english/paper/importService.js',
    'src/renderer/pages/paper/PaperReader.jsx',
    'src/renderer/pages/paper/MarkDetail.jsx',
  ];
  for (const file of files) {
    assert.ok(!read(file).includes('真题卷 · '), file);
  }
  assert.ok(read('src/main/english/paper/decks.js').includes('真题卷 · '));
});

test('侧栏不含答案/听力正文，标记详情无连带删卡', () => {
  const sidebar = read('src/renderer/pages/paper/PaperSidebar.jsx');
  assert.ok(!/answer_key|answerKey|听力正文/.test(sidebar));
  const detail = read('src/renderer/pages/paper/MarkDetail.jsx');
  assert.ok(!/同时删除|一起删除卡片|连带删卡/.test(detail));
  assert.ok(detail.includes('中文释义'));
});

test('勾画服务不写复习/练习记录表', () => {
  const source = read('src/main/english/paper/marks.js');
  assert.ok(!/INSERT INTO translation_reviews/i.test(source));
  assert.ok(!/INSERT INTO practice_records/i.test(source));
  assert.ok(!/INSERT INTO card_sessions/i.test(source));
  assert.ok(/E-PAPER-307/.test(source));
});
test('练习与解析服务保持隔离，不写复习/卡片缓存', () => {
  const practice = read('src/main/english/paper/practice.js');
  assert.ok(!/INSERT INTO translation_reviews/i.test(practice));
  assert.ok(!/INSERT INTO (practice_records|practice_sessions|card_sessions)/i.test(practice));
  assert.ok(!/getQueue|due_at\s*=|fsrs_applied\s*=\s*1/.test(practice));
  assert.ok(/fsrs_applied/.test(practice));

  const sentences = read('src/main/english/paper/sentences.js');
  assert.ok(!/INSERT INTO sentence_parses/i.test(sentences));
  assert.ok(!/INSERT INTO translation_reviews/i.test(sentences));
});

test('解析面板只读：无填入答案、无由分块生成的输入框', () => {
  const panel = read('src/renderer/pages/paper/SentencePanel.jsx');
  assert.ok(!/填入答案|复制到输入框/.test(panel));
  const inputs = (panel.match(/<input/g) || []).length;
  assert.equal(inputs, 0);
  assert.ok(/aria-expanded/.test(panel));
});

test('英译中：我认为正确只提示、不改分', () => {
  const source = read('src/renderer/pages/paper/ZhPractice.jsx');
  assert.ok(source.includes('判分仅供参考'));
  const claimBlock = source.slice(source.indexOf('const claimCorrect'), source.indexOf('const finish'));
  assert.ok(!/practiceSubmit|practiceSkip/.test(claimBlock));
});
test('例句投影：CARD_COLUMNS 含 source_ref，例句不进判分模块', () => {
  const review = read('src/main/translationReview.js');
  const block = review.slice(review.indexOf('const CARD_COLUMNS'), review.indexOf('function parseJsonArray'));
  assert.ok(/source_ref/.test(block));

  const grade = read('src/main/english/phrase/grade.js');
  assert.ok(!/paper_examples/.test(grade));
  assert.ok(!/card_recommendations/.test(grade));

  const quiz = read('src/main/english/practice/quiz.js');
  assert.ok(!/paper\/examples|paper\/recommend/.test(quiz));

  const examples = read('src/main/english/paper/examples.js');
  assert.ok(!/accepted_answers\s*=/.test(examples));
});

test('推荐表达不写旧列，出处组件无绝对路径与新路由', () => {
  const recommend = read('src/main/english/paper/recommend.js');
  assert.ok(!/recommendations_json/.test(recommend));

  const provenance = read('src/renderer/pages/paper/ExampleProvenance.jsx');
  assert.ok(!/[A-Za-z]:\\\\/.test(provenance));
  assert.ok(!/window\.location|pushState|location\.href/.test(provenance));
  assert.ok(provenance.includes('aria-label'));
});