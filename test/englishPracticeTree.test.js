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
  // 规则词形变化（sustained = 过去式/过去分词）不再算同根词，移到 inflections 在单词栏展示
  assert.deepEqual(textsOf(tree, 'kin'), ['sustainable']);
  assert.deepEqual((tree.inflections || []).map((item) => item.text), ['sustained']);
  assert.deepEqual(textsOf(tree, 'phrase'), ['sustained growth']);
  // adopt 与 sustain 拼写不相近，不能因为同一标签就算易混
  assert.deepEqual(textsOf(tree, 'confusable'), []);
  assert.equal(tree.counts.kin, 1);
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
  // 多词表达按 0.7.9 口径一律归「短语搭配」，重复写法只保留一条
  assert.equal(branchOf(tree, 'phrase').items.length, 1);
  assert.equal(branchOf(tree, 'variant').items.length, 0);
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
    root: { cardId: 'root', focusEn: 'sustain', tag: '环保', hintZh: '维持' },
    cards: [
      {
        cardId: 'ext1', focusEn: 'adopt', tag: '环保', hintZh: '采纳',
        isExtension: 1, extKind: 'confusable', extParentKey: 'sustain',
      },
      {
        cardId: 'ext2', focusEn: 'sustainable', tag: '环保', hintZh: '可持续的',
        isExtension: 1, extKind: 'kin', extParentKey: 'sustain',
      },
    ],
  });
  assert.deepEqual(textsOf(tree, 'confusable'), ['adopt']);
  assert.deepEqual(textsOf(tree, 'kin'), ['sustainable']);
  assert.equal(branchOf(tree, 'confusable').items[0].isExtension, true);
});

test('关系树：词组为中心只连同义词 / 词组，不出同根词 / 易混', () => {
  const tree = buildRelations({
    root: {
      cardId: 'p', focusEn: 'take effect', tag: '结果', hintZh: '见效',
      recommendations: [{ en: 'take action', zh: '采取行动' }],
    },
    cards: [
      { cardId: 'c1', focusEn: 'come into effect', tag: '结果', hintZh: '生效' },
      { cardId: 'c2', focusEn: 'effectiveness', tag: '结果', hintZh: '有效性' },
    ],
  });
  // 同根词 / 易混 一律为空，只剩同义词(可替换表达)与词组(短语搭配)
  assert.deepEqual(textsOf(tree, 'kin'), []);
  assert.deepEqual(textsOf(tree, 'confusable'), []);
  assert.ok(textsOf(tree, 'phrase').includes('come into effect'));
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
  // 多词表达（a growing number of）同样归「短语搭配」，不再冒充可替换表达
  assert.ok(textsOf(tree, 'phrase').includes('a growing number of'));
  assert.deepEqual(textsOf(tree, 'variant'), []);
  // 词组为中心只连同义词 / 词组，不再自动连「易混」
  assert.deepEqual(textsOf(tree, 'confusable'), []);
});

test('词根拆分：词根不在词干首尾且占比小就不算（dopamine ≠ min）', () => {
  const { analyzeWord } = require('../src/main/english/practice/morphemes.js');
  assert.equal(analyzeWord('dopamine'), null);
  const inducing = analyzeWord('inducing');
  assert.equal(inducing.root.text, 'duc');
  assert.equal(inducing.prefix.text, 'in');
});

test('词根：按词典标准取词根，虚词/查不到不出，且不随同根词变化', () => {
  // for / the 这类没有词根的虚词，不能把自己当成词根
  const fn = buildRelations({ root: { cardId: 'r-for', focusEn: 'for', hintZh: '' }, cards: [] });
  assert.equal(fn.rootWord, null);
  // 有标准词根的词直接给出词典词根（sustain → tain，contain → tain）
  const sustain = buildRelations({ root: { cardId: 'r-sus', focusEn: 'sustain', hintZh: '', acceptedAnswers: ['sustainable'] }, cards: [] });
  assert.equal(sustain.rootWord?.text, 'tain');
  // 词根只由「这个词本身」决定：换中心词（sustainable）仍是同一个词根 tain，不会变
  const derived = buildRelations({ root: { cardId: 'r-sus2', focusEn: 'sustainable', hintZh: '', acceptedAnswers: ['sustain'] }, cards: [] });
  assert.equal(derived.rootWord?.text, 'tain');
  // 词典里查不到可信词根的短词（act）不硬凑
  const act = buildRelations({ root: { cardId: 'r-act', focusEn: 'act', hintZh: '', acceptedAnswers: ['active', 'action'] }, cards: [] });
  assert.equal(act.rootWord, null);
});

test('词根词缀：同化前缀 ac- 能识别（accord = ac 向 + cord 心）', () => {
  const { analyzeWord, analyzePhrase } = require('../src/main/english/practice/morphemes.js');
  const accord = analyzeWord('accord');
  assert.equal(accord.prefix.text, 'ac');
  assert.equal(accord.prefix.meaning, '向');
  assert.equal(accord.root.text, 'cord');
  assert.equal(accord.root.meaning, '心');
  // 词组层面也走同一条链（记忆树「词根词缀」用的就是 analyzePhrase）
  const phrase = analyzePhrase('accord');
  assert.equal(phrase.root.text, 'cord');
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
