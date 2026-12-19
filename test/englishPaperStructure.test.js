'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { extractStructure } = require('../src/main/english/paper/structure.js');

function build(paragraphs, headings, items = []) {
  return extractStructure({ paragraphs, headings, items });
}

test('页眉跨页才剔除，单页不判', () => {
  const pages = [
    '2024年全国硕士研究生招生考试 英语（一）',
    'Section II Reading Comprehension',
    'Passage One',
    'The quick brown fox jumps over the lazy dog.',
  ];
  const items = [
    { pageNo: 1, inPageFirst: true, inPageLast: false },
    { pageNo: 1, inPageFirst: false, inPageLast: false },
    { pageNo: 1, inPageFirst: false, inPageLast: false },
    { pageNo: 1, inPageFirst: false, inPageLast: false },
  ];
  const result = build(pages, [true, true, true, false], items);
  const first = result.paragraphMeta[0];
  assert.notEqual(first.noiseReason, 'header');

  const repeated = ['2024年全国硕士研究生招生考试 英语（一）', 'A sentence.', '2024年全国硕士研究生招生考试 英语（一）', 'Another sentence.'];
  const repeatedItems = [
    { pageNo: 1, inPageFirst: true, inPageLast: false },
    { pageNo: 1, inPageFirst: false, inPageLast: false },
    { pageNo: 2, inPageFirst: true, inPageLast: false },
    { pageNo: 2, inPageFirst: false, inPageLast: false },
  ];
  const second = build(repeated, [true, false, true, false], repeatedItems);
  assert.equal(second.paragraphMeta[0].noiseReason, 'header');
});

test('页码与长段保护', () => {
  const paragraphs = ['- 10 -', 'This is a long paragraph. '.repeat(20) + '2024 大学'];
  const items = [
    { pageNo: 1, inPageFirst: false, inPageLast: true },
    { pageNo: 1, inPageFirst: true, inPageLast: false },
  ];
  const result = build(paragraphs, [false, false], items);
  assert.equal(result.paragraphMeta[0].noiseReason, 'page_number');
  assert.notEqual(result.paragraphMeta[1].noiseReason, 'header');
});

test('三区信号识别与写作占位计数', () => {
  const paragraphs = [
    'Section II Reading Comprehension',
    'Passage One',
    '21. What is the main idea?',
    'Section III Writing',
    'Part A Directions: Write a letter.',
  ];
  const result = build(paragraphs, [true, true, false, true, false]);
  assert.ok(result.sections.some((item) => item.section === 'reading'));
  assert.ok(result.sections.some((item) => item.section === 'writing'));
  assert.equal(result.flags.noReading, false);
});

test('无区信号时全文阅读并给出提示', () => {
  const paragraphs = ['The quick brown fox.', 'It jumps over the dog.', 'Then it runs away.'];
  const result = build(paragraphs, [false, false, false]);
  assert.equal(result.sections.length, 1);
  assert.equal(result.sections[0].section, 'reading');
  assert.equal(result.note, '未识别到明确分区');
  assert.equal(result.confidence, 'low');
});

test('无区信号时卷首短标题后恢复正文', () => {
  const paragraphs = [
    '2024 National Entrance Examination',
    'English (I)',
    'Many students find it difficult to maintain a healthy balance between study and life.',
  ];
  const result = build(paragraphs, [true, true, false]);
  assert.equal(result.paragraphMeta[0].section, 'front_matter');
  assert.equal(result.paragraphMeta[1].section, 'reading');
  assert.equal(result.paragraphMeta[2].section, 'reading');
  assert.equal(result.flags.noReading, false);
});

test('题号识别与 blockKey 稳定', () => {
  const paragraphs = ['Passage One', '21. First question?', 'Text one.', '22. Second question?', 'Text two.'];
  const first = build(paragraphs, [true, false, false, false, false]);
  const second = build(paragraphs, [true, false, false, false, false]);
  assert.deepEqual(first.questionNos, [21, 22]);
  assert.deepEqual(first.blocks.map((block) => block.blockKey), second.blocks.map((block) => block.blockKey));
  assert.ok(first.blocks.length >= 1);
});

test('正文含 listening 字样不误切区', () => {
  const paragraphs = [
    'Section II Reading Comprehension',
    'Passage One',
    'Listening to music can reduce stress, according to the study.',
  ];
  const result = build(paragraphs, [true, true, false]);
  assert.ok(result.sections.some((item) => item.section === 'reading'));
  assert.equal(result.sections.some((item) => item.section === 'listening'), false);
});
test('真实 CET 卷：Part 前缀、Unicode 罗马数字与合并 Directions 均能分区', () => {
  const paragraphs = [
    '2024年6月大学英语六级考试',
    'Part I Writing (30 minutes) Directions:For this part,you are allowed 30 minutes to write an essay.',
    'You should write at least 120 words.',
    'Part II Listening Comprehension (30 minutes) Section A Directions: In this section,you will hear two conversations.',
    '11.A) He is a teacher. B) He is a doctor.',
    'Part Ⅲ Reading Comprehension (40 minutes) Section A Directions: In this section,there is a passage.',
    '26. What is the main idea of the passage?',
    'Part IV Translation (30 minutes) Directions: For this part,you are allowed 30 minutes to translate.',
  ];
  const result = build(paragraphs, [true, true, false, true, false, true, false, true]);
  const counts = Object.fromEntries(result.sections.map((item) => [item.section, item.paragraphs]));
  assert.ok(counts.reading >= 2, JSON.stringify(counts));
  assert.ok(counts.listening >= 2, JSON.stringify(counts));
  assert.ok(counts.writing >= 3, JSON.stringify(counts));
  assert.equal(result.flags.noReading, false);
  assert.equal(result.note, '');
  assert.notEqual(result.confidence, 'low');
});
test('Section C 导语不单独成块', () => {
  const paragraphs = [
    'Part Ⅲ Reading Comprehension (40 minutes) Section A Directions: In this section,there is a passage.',
    '26. What is the main idea of the passage?',
    'Section B Directions: In this section,you are going to read a passage with ten statements.',
    'Section C Directions: There are 2 passages in this section.',
    'Passage One Questions 46 to 50 are based on the following passage. It is irrefutable.',
  ];
  const result = build(paragraphs, [true, false, true, true, true]);
  const labels = result.blocks.map((block) => block.blockLabel);
  assert.equal(labels.some((label) => /Section C/.test(label)), false, JSON.stringify(labels));
  assert.ok(labels.some((label) => /Passage One/.test(label)), JSON.stringify(labels));
});
test('粘连题号（36.Jackson / 46.What）可识别，小数与日期不误判', () => {
  const paragraphs = [
    'Part Ⅲ Reading Comprehension',
    'Passage One',
    '36.Jackson was said to have transferred his ownership of the oak tree to itself.',
    '46.What does the author mean by the phrase?',
    '47.The figure rose by 3.5 percent in 2024.6 and then stabilized.',
  ];
  const result = build(paragraphs, [true, true, false, false, false]);
  assert.deepEqual(result.questionNos, [36, 46, 47]);
  assert.equal(result.flags.fewQuestions, false);
  assert.equal(result.paragraphMeta[2].questionNo, 36);
  assert.equal(result.paragraphMeta[3].questionNo, 46);
  assert.equal(result.paragraphMeta[4].questionNo, 47);
});
