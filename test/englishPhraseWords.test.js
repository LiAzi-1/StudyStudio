'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { gradePhraseWords } = require('../src/main/english/phrase/grade.js');

test('词组按单词计分：全对 100%', () => {
  const result = gradePhraseWords('one two three four', 'one two three four');
  assert.equal(result.score, 1);
  assert.equal(result.verdict, 'correct');
  assert.equal(result.words.every((word) => word.status === 'correct'), true);
});

test('词组按单词计分：拼错一个词 75%，标红', () => {
  const result = gradePhraseWords('one two three for', 'one two three four');
  assert.equal(result.score, 0.75);
  assert.equal(result.verdict, 'partial');
  const wrong = result.words.find((word) => word.expected === 'four');
  assert.equal(wrong.status, 'wrong');
  assert.equal(wrong.score, 0);
});

test('词组按单词计分：动词变形错误 87.5%，标黄算一半', () => {
  const result = gradePhraseWords('has be implemented effectively', 'has been implemented effectively');
  assert.equal(result.score, 0.875);
  assert.equal(result.verdict, 'partial');
  const form = result.words.find((word) => word.expected === 'been');
  assert.equal(form.status, 'form');
  assert.equal(form.score, 0.5);
});