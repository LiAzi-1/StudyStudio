'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildRelations, emptyBranchHint } = require('../src/main/english/practice/relation.js');
const { ruleParse } = require('../src/main/english/practice/sentenceRule.js');

const branchOf = (tree, type) => tree.branches.find((branch) => branch.type === type);
const textsOf = (tree, type) => branchOf(tree, type).items.map((item) => item.text);

test('关系树：同根 / 可替换 / 短语 / 易混四分支', () => {
  const tree = buildRelations({
    root: { cardId: 'root', focusEn: 'sustain', tag: '环保', hintZh: '维持' },
    cards: [
      { cardId: 'c1', focusEn: 'sustainable', tag: '环保', hintZh: '可持续的' },
      { cardId: 'c2', focusEn: 'sustained', tag: '环保', hintZh: '持续的' },
      { cardId: 'c3', focusEn: 'sustained growth', tag: '环保', hintZh: '持续增长' },
      { cardId: 'c4', focusEn: 'adopt', tag: '环保', hintZh: '采纳' },
    ],
  });
  assert.equal(tree.ok, true);
  assert.deepEqual(tree.branches.map((branch) => branch.type), ['kin', 'variant', 'phrase', 'confusable']);
  assert.deepEqual(textsOf(tree, 'kin'), ['sustainable', 'sustained']);
  assert.deepEqual(textsOf(tree, 'phrase'), ['sustained growth']);
  // adopt 与 sustain 拼写不相近，不能因为同一标签就算易混
  assert.deepEqual(textsOf(tree, 'confusable'), []);
  assert.equal(tree.counts.kin, 2);
});

test('关系树：无可用卡片时四枝都提示空', () => {
  const tree = buildRelations({ root: { cardId: 'x', focusEn: 'be likely to do', tag: '预测' }, cards: [] });
  assert.equal(tree.ok, true);
  assert.deepEqual(tree.counts, { kin: 0, variant: 0, phrase: 0, confusable: 0 });
  assert.deepEqual(emptyBranchHint(tree.branches), ['kin', 'variant', 'phrase', 'confusable']);
});

test('关系树：空 focus 返回 E-TREE-001', () => {
  const tree = buildRelations({ root: { cardId: 'x', focusEn: '' }, cards: [] });
  assert.equal(tree.ok, false);
  assert.equal(tree.code, 'E-TREE-001');
});

test('关系树：推荐表达里的近义说法进「可替换表达」，同根词进「同根词」', () => {
  const tree = buildRelations({
    root: {
      cardId: 'r1',
      focusEn: 'alleviate',
      tag: '真题卷',
      hintZh: 'vt. 减轻',
      recommendations: [
        { en: 'ease', zh: '缓解' },
        { en: 'relieve', zh: '减轻' },
        { en: 'alleviation', zh: '减轻（名词）' },
      ],
    },
    cards: [],
  });
  assert.deepEqual(textsOf(tree, 'variant'), ['ease', 'relieve']);
  assert.equal(branchOf(tree, 'variant').items[0].gloss, '缓解', '推荐表达用自己的中文，不要退回词条释义');
  assert.deepEqual(textsOf(tree, 'kin'), ['alleviation'], '同根词不该混在推荐表达里');
});

test('关系树：推荐表达与可替换表达重复时只留一条', () => {
  const tree = buildRelations({
    root: {
      cardId: 'r2',
      focusEn: 'reduce labor costs',
      tag: '降低成本',
      acceptedAnswers: ['lower labor costs'],
      recommendations: [{ en: 'Lower Labor Costs', zh: '降低人工成本' }],
    },
    cards: [],
  });
  assert.equal(branchOf(tree, 'variant').items.length, 1);
});

test('关系树：易混只收形近不同族，同族词不再算易混', () => {
  const tree = buildRelations({
    root: { cardId: 'p', focusEn: 'principle', tag: '概念', hintZh: '原则' },
    cards: [
      { cardId: 'a', focusEn: 'principal', tag: '概念', hintZh: '主要的' },
      { cardId: 'b', focusEn: 'principled', tag: '概念', hintZh: '有原则的' },
    ],
  });
  assert.deepEqual(textsOf(tree, 'confusable'), ['principal']);
  assert.deepEqual(textsOf(tree, 'kin'), ['principled']);
});

test('关系树：AI 拓展词按声明类型归位（语义易混不必拼写相近）', () => {
  const tree = buildRelations({
    root: { cardId: 'root', focusEn: 'economic growth', tag: '经济', hintZh: '经济增长' },
    cards: [
      {
        cardId: 'ext1', focusEn: 'prosperity', tag: '经济', hintZh: '繁荣',
        isExtension: 1, extKind: 'confusable', extParentKey: 'economic growth',
      },
      {
        cardId: 'ext2', focusEn: 'economy', tag: '经济', hintZh: '经济',
        isExtension: 1, extKind: 'kin', extParentKey: 'economic growth',
      },
    ],
  });
  assert.deepEqual(textsOf(tree, 'confusable'), ['prosperity']);
  assert.deepEqual(textsOf(tree, 'kin'), ['economy']);
  assert.equal(branchOf(tree, 'confusable').items[0].isExtension, true);
});

test('关系树：多词根卡片的短语搭配按中心词归并', () => {
  const tree = buildRelations({
    root: { cardId: 'root', focusEn: 'the number of + 名词', tag: '数量', acceptedAnswers: ['a growing number of'] },
    cards: [
      { cardId: 'c1', focusEn: 'the amount of + 名词', tag: '数量' },
      { cardId: 'c2', focusEn: 'the number of teachers', tag: '其他' },
      { cardId: 'c3', focusEn: 'at the mercy of + 名词', tag: '数量' },
    ],
  });
  assert.ok(textsOf(tree, 'phrase').includes('the number of teachers'));
  assert.deepEqual(textsOf(tree, 'variant'), ['a growing number of']);
  assert.ok(textsOf(tree, 'confusable').includes('the amount of + 名词'));
  assert.ok(!textsOf(tree, 'confusable').includes('at the mercy of + 名词'), '仅同标签、字面不相似不应算易混');
});

test('词根拆分：词根不在词干首尾且占比小就不算（dopamine ≠ min）', () => {
  const { analyzeWord } = require('../src/main/english/practice/morphemes.js');
  assert.equal(analyzeWord('dopamine'), null);
  const inducing = analyzeWord('inducing');
  assert.equal(inducing.root.text, 'duc');
  assert.equal(inducing.prefix.text, 'in');
});

test('规则拆解：从句与修饰可分出', () => {
  const result = ruleParse("It is education that shapes a person's future.");
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'rule');
  assert.equal(result.parse.main.map((piece) => piece.t).join(' '), 'It is education');
  assert.ok(result.parse.parts.length >= 1);
  assert.ok(result.parse.parts.some((part) => /that/i.test(part.note || '')));
});

test('规则拆解：超长与空例句给出可读错误', () => {
  const tooLong = ruleParse('a'.repeat(401));
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, 'E-BREAK-001');
  const empty = ruleParse('   ');
  assert.equal(empty.ok, false);
});

test('规则拆解：无从句时主句为全句', () => {
  const result = ruleParse('Recent years have witnessed rapid development.');
  assert.equal(result.ok, true);
  assert.equal(result.parse.parts.length, 0);
  assert.ok(result.parse.main.map((piece) => piece.t).join(' ').includes('Recent years'));
});
