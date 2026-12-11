'use strict';
/**
 * 「用法 / 高频搭配 / 议论文用法」单元格 → 推荐表达。
 * 真实资料（四六级考前救命词）里这一列是整段中文说明 + 中英对照搭配 + 例句，
 * 导入时曾整列被丢掉，这里锁住解析口径。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { parseUsageCell, parsePhoneticCell } = require('../src/main/english/phrase/usage.js');
const { extractPhraseCard } = require('../src/main/english/phrase/extract.js');

test('parseUsageCell：高频搭配拆成英文+中文，例句单独取出', () => {
  const cell = '高频搭配：a performance appraisal（绩效考核）、an objective appraisal（客观评估）。'
    + '例句：A fair performance appraisal should recognise teamwork as well as individual achievements.（公平的绩效考核既应认可团队合作，也应认可个人成绩。）'
    + '可用于讨论单位如何合理评价员工。';
  const result = parseUsageCell(cell);
  assert.deepEqual(result.pairs, [
    { en: 'a performance appraisal', zh: '绩效考核' },
    { en: 'an objective appraisal', zh: '客观评估' },
  ]);
  assert.equal(result.example.en, 'A fair performance appraisal should recognise teamwork as well as individual achievements.');
  assert.equal(result.example.zh, '公平的绩效考核既应认可团队合作，也应认可个人成绩。');
  assert.ok(result.notes.startsWith('可用于'));
});

test('parseUsageCell：没有括号时按第一个汉字切开', () => {
  const result = parseUsageCell('高频搭配：conduct a census 进行普查、census data 普查数据。');
  assert.deepEqual(result.pairs, [
    { en: 'conduct a census', zh: '进行普查' },
    { en: 'census data', zh: '普查数据' },
  ]);
});

test('parseUsageCell：词内斜杠不当分隔符，括号内的斜杠也不切', () => {
  const result = parseUsageCell('高频搭配：play a prominent role/part in...。例句：Women now play a prominent role in scientific research.（如今女性在科学研究中发挥着重要作用。）');
  assert.equal(result.pairs.length, 1);
  assert.equal(result.pairs[0].en, 'play a prominent role/part in...');
  const nested = parseUsageCell('高频搭配：be (directly/inversely) proportional to（与……成正/反比）');
  assert.deepEqual(nested.pairs, [{ en: 'be (directly/inversely) proportional to', zh: '与……成正/反比' }]);
});

test('parseUsageCell：`举例：` 不是「例：」，不能把搭配当成例句', () => {
  const result = parseUsageCell('用于立论/举例：make a resolution to do sth。例句：High-resolution satellite images have made it easier for scientists to monitor environmental changes.（高分辨率卫星图像使科学家更容易监测环境变化。）');
  assert.deepEqual(result.pairs, [{ en: 'make a resolution to do sth', zh: '' }]);
  assert.ok(result.example.en.startsWith('High-resolution satellite images'));
});

test('parseUsageCell：整句不进推荐表达，纯英文列表照收', () => {
  const sentenceOnly = parseUsageCell('例句：The policy is based on the premise that early education benefits all children equally.（这项政策基于早期教育能平等惠及所有儿童这一前提。）');
  assert.deepEqual(sentenceOnly.pairs, []);
  const plain = parseUsageCell('a performance appraisal / an objective appraisal');
  assert.deepEqual(plain.pairs.map((item) => item.en), ['a performance appraisal', 'an objective appraisal']);
});

test('parseUsageCell：空值与无英文的说明返回空结果', () => {
  assert.deepEqual(parseUsageCell(''), { pairs: [], example: null, notes: '' });
  const chineseOnly = parseUsageCell('议论文中多用于举例论证，位置灵活。');
  assert.deepEqual(chineseOnly.pairs, []);
});

test('parsePhoneticCell：英美两段音标拼成内部格式', () => {
  assert.equal(parsePhoneticCell('/ˌʌndəˈɡəʊ/；美 /ˌʌndərˈɡoʊ/'), '/ˌʌndəˈɡəʊ/ /ˌʌndərˈɡoʊ/');
  assert.equal(parsePhoneticCell('/əˈpreɪzəl/'), '/əˈpreɪzəl/');
  assert.equal(parsePhoneticCell(''), '');
});

test('extractPhraseCard：资料里的搭配进推荐表达，焦点自身与例句重合并入的丢掉', () => {
  const card = extractPhraseCard({
    pattern: 'appraisal',
    trigger: 'n. 评价、评估',
    answer: 'The editor’s appraisal of the draft focused on whether its argument would make sense.',
    prompt: '编辑评价这篇初稿时，主要看读者能不能理解它的论证。',
    pron: '/əˈpreɪzəl/',
    recommended: [
      { en: 'a performance appraisal', zh: '绩效考核' },
      { en: 'appraisal', zh: '评价' },
      { en: 'The editor’s appraisal of the draft focused on whether its argument would make sense.', zh: '' },
    ],
  });
  assert.equal(card.extraction_status, 'ready');
  assert.equal(card.pron, '/əˈpreɪzəl/');
  assert.deepEqual(card.__recommended, [{ en: 'a performance appraisal', zh: '绩效考核' }]);
});
