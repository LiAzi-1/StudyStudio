'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { seedFrom, mulberry32 } = require('../src/main/english/practice/prng.js');
const { buildShadowTarget, diffShadow } = require('../src/main/english/practice/shadow.js');
const { buildPool, buildChoiceQuestion, buildTrueFalse, buildQuizQuestion, toClientQuestion, gradeQuiz } = require('../src/main/english/practice/quiz.js');

test('prng 同种子输出稳定', () => {
  const a = seedFrom('c1', '2026-11-25', 1, 'choice');
  const b = seedFrom('c1', '2026-11-25', 1, 'choice');
  assert.equal(a, b);
  const rand = mulberry32(a);
  assert.equal(typeof rand(), 'number');
  assert.ok(rand() >= 0 && rand() < 1);
});

test('跟打：100% 完成与错误差异', () => {
  const target = buildShadowTarget('Recent years have witnessed + 名词');
  assert.equal(target.ok, true);
  const good = diffShadow('Recent years have witnessed the rapid development', target);
  assert.equal(good.hitRatio, 1);
  assert.equal(good.isCompleted, true);
  const bad = diffShadow('Recent years has witnessed the rapid development', target);
  assert.ok(bad.hitRatio < 1);
  assert.equal(bad.isCompleted, false);
  assert.ok(bad.states.some((item) => item.state === 'wrong'));
  assert.ok(bad.states.some((item) => item.state === 'missing'));
});

test('跟打：空输入与无目标', () => {
  const target = buildShadowTarget('');
  assert.equal(target.ok, false);
  assert.equal(target.disabledReason, 'E-PRAC-001');
  const empty = diffShadow('   ', buildShadowTarget('the number of + 名词'));
  assert.equal(empty.incompleteReason, 'E-PRAC-003');
});

test('自测：干扰项排除已变体与相似项', () => {
  const root = {
    cardId: 'root',
    focusEn: 'the number of + 名词',
    acceptedAnswers: ['an increasing number of'],
    exampleEn: 'The number of students has increased.',
  };
  const { pool, rejected } = buildPool({
    root,
    candidates: [
      { cardId: 'a', focusEn: 'the number of' },
      { cardId: 'b', focusEn: 'an increasing number of' },
      { cardId: 'c', focusEn: 'a growing number of' },
      { cardId: 'd', focusEn: 'the amount of + 名词' },
      { cardId: 'e', focusEn: 'in terms of + 名词' },
      { cardId: 'f', focusEn: 'at the expense of + 名词' },
    ],
  });
  assert.ok(rejected.some((item) => item.reason === 'too_similar'));
  assert.ok(rejected.some((item) => item.reason === 'is_variant'));
  assert.ok(pool.length >= 3);
});

test('自测：四选一结构、投影不含答案键', () => {
  const root = {
    cardId: 'root',
    focusEn: 'the number of + 名词',
    hintZh: '……的数量',
    acceptedAnswers: [],
  };
  const pool = [
    { text: 'a growing number of' },
    { text: 'the amount of + 名词' },
    { text: 'in terms of + 名词' },
    { text: 'at the expense of + 名词' },
  ];
  const question = buildChoiceQuestion({ root, pool, seed: seedFrom('root', '2026-11-25', 1) });
  assert.equal(question.kind, 'quiz_choice');
  assert.equal(question.options.length, 4);
  assert.ok(question.options.some((option) => option.text === root.focusEn));
  assert.ok(question.answerKey);
  assert.notEqual(question.answerKey, 'A');
  const client = toClientQuestion(question);
  assert.equal(Object.prototype.hasOwnProperty.call(client, 'answerKey'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(client, 'focus_en'), false);
  const graded = gradeQuiz(question, question.answerKey);
  assert.equal(graded.correct, 1);
});

test('自测：池不足降级为判断，判断题含篡改说明', () => {
  const question = buildQuizQuestion({
    card: { cardId: 'c1', focusEn: 'the number of + 名词', acceptedAnswers: [] },
    pool: [],
    seed: 7,
    kind: 'quiz_choice',
  });
  assert.equal(question.kind, 'quiz_tf');
  assert.ok(question.statement);
  if (question.tfIsTrue === 0) assert.ok(question.tamperNote);
  const client = toClientQuestion(question);
  assert.equal(Object.prototype.hasOwnProperty.call(client, 'answerKey'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(client, 'tfIsTrue'), false);
});

test('自测：判断题错误项不与原句相似', () => {
  for (let index = 0; index < 20; index += 1) {
    const question = buildTrueFalse({
      root: { cardId: 'c1', focusEn: 'Recent years have witnessed + 名词', acceptedAnswers: [] },
      seed: index,
    });
    assert.equal(question.kind, 'quiz_tf');
    if (question.tfIsTrue === 0) {
      assert.ok(question.tamperNote, `index ${index}`);
      assert.notEqual(question.statement, 'Recent years have witnessed + 名词');
    }
  }
});

test('语音听写改造：判断题不再把近义答案当作正确陈述（近义不算对）', () => {
  const focus = 'Recent years have witnessed + 名词';
  const acceptedAnswers = ['an increasing number of', 'a growing number of'];
  // 无论种子如何，判为「对」时陈述必须是原词本身，绝不能是近义答案
  for (let index = 0; index < 40; index += 1) {
    const question = buildTrueFalse({
      root: { cardId: 'c1', focusEn: focus, acceptedAnswers },
      seed: index,
    });
    assert.equal(question.kind, 'quiz_tf');
    if (question.tfIsTrue === 1) {
      assert.equal(question.statement, focus, `index ${index}`);
      assert.ok(!acceptedAnswers.includes(question.statement));
    }
  }
});