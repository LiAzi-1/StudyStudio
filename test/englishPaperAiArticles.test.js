'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeArticles,
  normalizeGeneratedQuestions,
  formatQuestionParagraph,
  buildOutline,
  looksLikeVocabularyList,
} = require('../src/main/english/paper/aiArticles.js');

test('外刊拆篇：过滤越界/单段/重叠，按起始段落排序', () => {
  const ranges = normalizeArticles([
    { title: 'B', start: 5, end: 9 },
    { title: 'A', start: 0, end: 4 },
    { title: '重叠', start: 3, end: 6 },
    { title: '越界', start: 8, end: 99 },
    { title: '单段', start: 10, end: 10 },
    { title: '', start: 'x', end: 2 },
  ], 12);
  assert.deepEqual(ranges, [
    { title: 'A', start: 0, end: 4 },
    { title: '重叠', start: 5, end: 6 },
    { title: 'B', start: 7, end: 9 },
    { title: '越界', start: 10, end: 11 },
  ]);
  assert.deepEqual(normalizeArticles({ articles: [{ title: 'Only', start: 0, end: 3 }] }, 5), [
    { title: 'Only', start: 0, end: 3 },
  ]);
});

test('AI 出题规范化：四选一、答案字母/文本都接受、只取 5 题', () => {
  const questions = normalizeGeneratedQuestions({
    questions: [
      {
        stem: ' What is the main idea? ',
        options: ['A) It is about trees.', 'B) It is about rivers.', 'C) It is about birds.', 'D) It is about rocks.'],
        answer: 'a',
        analysis: ' 第一段指出…… ',
      },
      {
        stem: 'Why does the author mention X?',
        options: { A: 'To praise', B: 'To criticize', C: 'To compare', D: 'To warn' },
        answer: 'To compare',
        analysis: '依据第二段',
      },
      { stem: '缺选项', options: ['A) one', 'B) two'], answer: 'A' },
      { stem: '', options: ['A', 'B', 'C', 'D'], answer: 'A' },
      { stem: 'Q3', options: ['a', 'b', 'c', 'd'], answer: 'D' },
      { stem: 'Q4', options: ['a', 'b', 'c', 'd'], answer: 'B' },
      { stem: 'Q5', options: ['a', 'b', 'c', 'd'], answer: 'C' },
      { stem: 'Q6', options: ['a', 'b', 'c', 'd'], answer: 'A' },
    ],
  }, 5);
  assert.equal(questions.length, 5);
  assert.equal(questions[0].stem, 'What is the main idea?');
  assert.deepEqual(questions[0].options, ['It is about trees.', 'It is about rivers.', 'It is about birds.', 'It is about rocks.']);
  assert.equal(questions[0].answer, 'A');
  assert.equal(questions[0].analysis, '第一段指出……');
  assert.equal(questions[1].answer, 'C');
  assert.deepEqual(questions[1].options, ['To praise', 'To criticize', 'To compare', 'To warn']);
  assert.equal(questions[2].answer, 'D');
});

test('题目段落：题号补零两位，阅读器正则能切出题干与 A)–D) 选项', () => {
  const paragraph = formatQuestionParagraph(1, {
    stem: 'What does the author imply?',
    options: ['He agrees.', 'He doubts.', 'He ignores.', 'He praises.'],
    answer: 'B',
    analysis: '',
  });
  assert.ok(paragraph.startsWith('01. What does the author imply? '));
  assert.ok(paragraph.includes('A)He agrees. B)He doubts. C)He ignores. D)He praises.'));

  // 与 PaperReader.parseQuestions 同款规则：两位题号 + 「.」+ 可选空格 + 大写字母开头
  const starts = [...paragraph.matchAll(/(?:^|\s)(\d{2})\.\s*(?=[A-Z])/g)].map((m) => m[1]);
  assert.deepEqual(starts, ['01']);
  const options = [...paragraph.matchAll(/(?:^|\s)([A-D])\)/g)].map((m) => m[1]);
  assert.deepEqual(options, ['A', 'B', 'C', 'D']);
  const five = formatQuestionParagraph(5, { stem: 'Last one?', options: ['a', 'b', 'c', 'd'] });
  assert.ok(five.startsWith('05. Last one?'));
});

test('拆篇大纲：编号 + 截断摘要，超长时截停', () => {
  const outline = buildOutline(['First paragraph.', 'Second paragraph. '.repeat(20), 'Third.'], 130);
  const lines = outline.split('\n');
  assert.ok(lines[0].startsWith('0: First paragraph.'));
  assert.ok(lines[1].startsWith('1: Second paragraph.'));
  assert.ok(lines[1].length <= '1: '.length + 100);
  assert.ok(!outline.includes('2: Third.'));
});

test('非文章识别：词汇表 / 中文笔记会被拦下，英文文章正常放行', () => {
  const vocab = [
    'demographic /ˌdeməˈɡræfɪk/ 人口统计学的 doomsday n. 世界末日',
    'miss the mark 没达到目的，没成功',
    'dire adj. 严重的，极端的',
    '1.',
    'carry … significance',
    '他的研究对于推动考古学的发展具有重要意义。',
    'notoriety /ˌnəʊtərˈaɪəti/ n. 臭名昭著，声名狼藉',
    'in sight 可见范围之内',
    '13. 从调查结果中我们可以推断，多数人支持更严格的污染控制。',
  ];
  assert.equal(looksLikeVocabularyList(vocab), true);
  const article = [
    'Scholars mistook a fleeting population boom for a timeless law in 1960. They are not the only ones making flawed predictions about the future.',
    'Friday the 13th of November 2026 carries no particular significance, yet this date gained scientific notoriety when two researchers published a famous prediction.',
    'The model employed by the authors was not wrong mathematically, but it was historically contingent and shaped by changing circumstances.',
    'Time series studies of global population growth face important limitations that deserve careful attention from historians and economists.',
    'As of Friday, 13 November 2026, the global population will stand at roughly 8.3 billion, and it continues to grow, but at a steadily declining rate.',
    'The failure of the doomsday equation is ultimately a cautionary tale about the dangers of extrapolating from historically exceptional circumstances.',
    'Their projections are not wrong mathematically, and their concern about aging societies is well founded, but both rest on treating fertility as invariant.',
    'Without dismissing the transformative potential of artificial intelligence, it is crucial to remember that extrapolating current scaling laws indefinitely is risky.',
  ];
  assert.equal(looksLikeVocabularyList(article), false);
  assert.equal(looksLikeVocabularyList(article.slice(0, 5)), false);
});
