'use strict';
/**
 * xlsx 词表导入：列按表头角色定位，而不是按固定列号。
 * 真实资料（四六级考前救命词）的「议论文用法（含中文翻译）」既像「用法」又像「中文翻译」，
 * 旧实现按固定列号只读 8 列，整列搭配被丢掉；这里锁住「最长别名优先」的判定。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');

const translationReview = require('../src/main/translationReview.js');

function writeBook(rows, sheetName = '词汇详解') {
  const { makeTmpDir } = require('./helpers/tmpDir.js');
  const dir = makeTmpDir('xlsx-import-');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'vocab.xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheetName);
  XLSX.writeFile(wb, file);
  return file;
}

const HEADER = [
  '序号', '单词', '档位', '来源', '备注', '音标', '常见意思', '熟词僻义',
  '感情色彩·近义词辨析·易错点', '议论文用法（含中文翻译）', '例句', '例句中文翻译',
];

const APPRAISAL_ROW = [
  2, 'appraisal', 'B尽量要拼写', '六级', '六级新增', '/əˈpreɪzəl/',
  'n. 评价、评估；工作表现考核；资产估价', '无',
  'evaluation 泛指按一定标准作评价；appraisal 在职场和资产估价中尤其常见。',
  '高频搭配：a performance appraisal（绩效考核）、an objective appraisal（客观评估）。'
    + '例句：A fair performance appraisal should recognise teamwork as well as individual achievements.'
    + '（公平的绩效考核既应认可团队合作，也应认可个人成绩。）可用于讨论单位如何合理评价员工。',
  "The editor's appraisal of the draft focused on whether its argument would make sense to readers.",
  '编辑评价这篇初稿时，主要看背景知识不多的读者能不能理解它的论证。',
];

test('parseTranslationFile：用法列不会被「中文翻译」抢走，音标与搭配都能读全', () => {
  const file = writeBook([HEADER, APPRAISAL_ROW]);
  const parsed = translationReview.parseTranslationFile(file);
  assert.equal(parsed.cards.length, 1);
  const card = parsed.cards[0];
  assert.equal(card.pattern, 'appraisal');
  assert.equal(card.prompt, '编辑评价这篇初稿时，主要看背景知识不多的读者能不能理解它的论证。');
  assert.equal(card.answer, "The editor's appraisal of the draft focused on whether its argument would make sense to readers.");
  assert.equal(card.pron, '/əˈpreɪzəl/');
  assert.equal(card.tag, 'B尽量要拼写 · 六级 · 六级新增');
  assert.deepEqual(card.recommended, [
    { en: 'a performance appraisal', zh: '绩效考核' },
    { en: 'an objective appraisal', zh: '客观评估' },
  ]);
});

test('parseTranslationFile：列序打乱、多出无关列也能按表头对上', () => {
  const shuffledHeader = ['例句中文翻译', '单词', '议论文用法（含中文翻译）', '备注', '例句', '常见意思', '音标', '无关列'];
  const shuffledRow = [
    '编辑评价这篇初稿时，主要看读者能不能理解它的论证。',
    'appraisal',
    '高频搭配：a performance appraisal（绩效考核）',
    '六级新增',
    "The editor's appraisal of the draft focused on whether its argument would make sense to readers.",
    'n. 评价、评估',
    '/əˈpreɪzəl/',
    '随便什么',
  ];
  const file = writeBook([shuffledHeader, shuffledRow]);
  const parsed = translationReview.parseTranslationFile(file);
  assert.equal(parsed.cards.length, 1);
  const card = parsed.cards[0];
  assert.equal(card.pattern, 'appraisal');
  assert.equal(card.pron, '/əˈpreɪzəl/');
  assert.equal(card.prompt, '编辑评价这篇初稿时，主要看读者能不能理解它的论证。');
  assert.equal(card.answer, "The editor's appraisal of the draft focused on whether its argument would make sense to readers.");
  assert.deepEqual(card.recommended, [{ en: 'a performance appraisal', zh: '绩效考核' }]);
});

test('parseTranslationFile：认不出词表结构时退回 8 列模板', () => {
  const header = ['序号', '中文信息功能', '中文触发词/常见说法', '推荐句型/核心表达', '可替换谓语/表达', '英文例句', '中文翻译', '避坑提醒'];
  const row = [1, '环境', '采取措施', 'take measures', 'adopt measures', 'They took measures to cut waste.', '他们采取措施减少浪费。', '正式文体'];
  const file = writeBook([header, row], 'Sheet1');
  const parsed = translationReview.parseTranslationFile(file);
  assert.equal(parsed.cards.length, 1);
  assert.equal(parsed.cards[0].pattern, 'take measures');
  assert.equal(parsed.cards[0].alternatives, 'adopt measures');
});
