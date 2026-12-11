'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { gradeFocusAnswer } = require('../src/main/english/phrase/grade.js');

const card = {
  focus_en: 'Recent years have witnessed + 名词',
  focus_blocks: JSON.stringify(['recent years have witnessed']),
  accepted_answers: JSON.stringify(['an increasing number of', 'a growing number of']),
  example_en: 'Recent years have witnessed the rapid development of China NEV industry.',
};

test('固定词块命中判正确', () => {
  const result = gradeFocusAnswer('Recent years have witnessed rapid development', card);
  assert.equal(result.verdict, 'correct');
  assert.equal(result.score, 1);
});

test('可替换表达命中判正确', () => {
  const result = gradeFocusAnswer('a growing number of', card);
  assert.equal(result.verdict, 'correct');
  assert.equal(result.matchedCandidate, 'a growing number of');
});

test('占位符不需要默写', () => {
  const result = gradeFocusAnswer('recent years have witnessed', card);
  assert.equal(result.verdict, 'correct');
  const withPlaceholder = gradeFocusAnswer('recent years have witnessed + 名词', card);
  assert.equal(withPlaceholder.verdict, 'correct');
});

test('缺词块进入部分或错误', () => {
  const partial = gradeFocusAnswer('recent years', card);
  assert.notEqual(partial.verdict, 'correct');
  const wrong = gradeFocusAnswer('something completely different', card);
  assert.equal(wrong.verdict, 'wrong');
  assert.deepEqual(wrong.missingBlocks, ['recent years have witnessed']);
});

test('例句绝不参与判分', () => {
  const base = gradeFocusAnswer('recent years have witnessed', card);
  const withoutExample = gradeFocusAnswer('recent years have witnessed', { ...card, example_en: '' });
  const changedExample = gradeFocusAnswer('recent years have witnessed', { ...card, example_en: 'Totally different sentence.' });
  assert.deepEqual(base, withoutExample);
  assert.deepEqual(base, changedExample);
  // 直接抄例句不应因“像例句”而加分
  const copyExample = gradeFocusAnswer(card.example_en, card);
  assert.ok(copyExample.score <= 1);
});