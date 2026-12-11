'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  cardWeight,
  correctRate,
  weightedSampleWithoutReplacement,
} = require('../src/main/english/practice/quizPlan.js');

test('cardWeight：冷启动与权重封顶', () => {
  assert.equal(cardWeight(0, 0), 1);
  assert.equal(cardWeight(2, 2), 1);
  assert.equal(cardWeight(10, 10), 1);
  assert.equal(cardWeight(10, 5), 2);
  assert.equal(cardWeight(10, 0), 3);
  assert.ok(cardWeight(100, 0) <= 3);
});

test('correctRate：零次与越界归一', () => {
  assert.equal(correctRate(0, 0), 0);
  assert.equal(correctRate(5, 10), 0.5);
  assert.equal(correctRate(20, 10), 1);
});

test('加权抽样：不重复且数量正确', () => {
  const items = [1, 2, 3, 4, 5];
  const picked = weightedSampleWithoutReplacement(items, 3, () => 1, Math.random);
  assert.equal(picked.length, 3);
  assert.equal(new Set(picked).size, 3);
});

test('加权抽样：数量超过池大小时截断', () => {
  const picked = weightedSampleWithoutReplacement(['a', 'b'], 5, () => 1, Math.random);
  assert.equal(picked.length, 2);
});

test('加权抽样：权重全 0 时均匀兜底', () => {
  const picked = weightedSampleWithoutReplacement(['a', 'b', 'c'], 2, () => 0, Math.random);
  assert.equal(picked.length, 2);
  assert.equal(new Set(picked).size, 2);
});

test('低正确率词条更容易被抽中（统计倾向）', () => {
  const items = ['A', 'B'];
  const weightOf = (x) => (x === 'A' ? 3 : 1);
  let firstA = 0;
  const rounds = 2000;
  for (let i = 0; i < rounds; i += 1) {
    if (weightedSampleWithoutReplacement(items, 1, weightOf, Math.random)[0] === 'A') firstA += 1;
  }
  assert.ok(firstA / rounds > 0.6, `A 首抽比例 ${(firstA / rounds).toFixed(3)} 未明显高于 B`);
});