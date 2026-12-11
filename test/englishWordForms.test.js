'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { mentionsWord, wordForms } = require('../src/main/english/wordForms.js');

test('mentionsWord 认得不规则复数（thief → thieves）', () => {
  assert.equal(mentionsWord('The thieves stole $10,000 and several pieces of jewelry.', 'thief'), true);
  assert.equal(mentionsWord('The leaves fell in autumn.', 'leaf'), true);
  assert.equal(mentionsWord('She sharpened the knives.', 'knife'), true);
  assert.equal(mentionsWord('Two women were waiting outside.', 'woman'), true);
  assert.equal(mentionsWord('The children played in the yard.', 'child'), true);
});

test('mentionsWord 认得规则变形', () => {
  assert.equal(mentionsWord('She studies hard every day.', 'study'), true);
  assert.equal(mentionsWord('They studied all night.', 'study'), true);
  assert.equal(mentionsWord('He is running fast.', 'run'), true);
  assert.equal(mentionsWord('The police caught the thief.', 'thief'), true);
  assert.equal(mentionsWord('This is bigger than that.', 'big'), true);
});

test('mentionsWord 反查：文本里是变形、目标词是变形也能对上', () => {
  assert.equal(mentionsWord('A study was published.', 'studies'), true);
  assert.equal(mentionsWord('The thief escaped.', 'thieves'), true);
});

test('mentionsWord 认得复合词里的不规则词尾', () => {
  assert.equal(mentionsWord('Maine fishermen are finding it difficult to make a living.', 'fisherman'), true);
  assert.equal(mentionsWord('The policemen were standing outside.', 'policeman'), true);
  assert.equal(mentionsWord('Her grandchildren visited on Sunday.', 'grandchild'), true);
});

test('mentionsWord 不会因为词形规则误判无关句子', () => {
  assert.equal(mentionsWord('This sentence has nothing to do with it.', 'thief'), false);
  assert.equal(mentionsWord('', 'thief'), false);
  assert.equal(mentionsWord('anything', ''), false);
  // 词组按整体匹配，不拆成单个词
  assert.equal(mentionsWord('Please turn down the volume.', 'turn down'), true);
  assert.equal(mentionsWord('Please turn the volume down.', 'turn down'), false);
});

test('wordForms 覆盖原形与常见变形', () => {
  const forms = wordForms('thief');
  assert.equal(forms.has('thief'), true);
  assert.equal(forms.has('thieves'), true);
  assert.equal(wordForms('').size, 0);
});
