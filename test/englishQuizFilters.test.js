'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { filterCards, computeBlank, focusTarget, looksLikeSentence, looksLikeWrittenSentence, hasUsableExample } = require('../src/main/english/practice/quizFilters.js');

const cards = [
  { id: 'a', deck_id: 'd1', primary_category: 'new', card_kind: 'phrase', focus_en: 'take measures' },
  { id: 'b', deck_id: 'd2', primary_category: 'rare', card_kind: 'word', focus_en: 'abandon' },
  { id: 'c', deck_id: 'd1', primary_category: 'new', card_kind: 'word', focus_en: 'witness' },
];

test('filterCards：按词库/分类/类型/来源过滤', () => {
  assert.deepEqual(filterCards(cards, { decks: ['d1'] }).map((c) => c.id), ['a', 'c']);
  assert.deepEqual(filterCards(cards, { categories: ['rare'] }).map((c) => c.id), ['b']);
  assert.deepEqual(filterCards(cards, { kinds: ['phrase'] }).map((c) => c.id), ['a']);
  assert.deepEqual(filterCards(cards, { kinds: ['word'] }).map((c) => c.id), ['b', 'c']);
  assert.deepEqual(filterCards(cards, { sources: ['typed'] }, new Set(['a', 'b'])).map((c) => c.id), ['a', 'b']);
  assert.equal(filterCards(cards, { sources: ['all'] }, new Set(['a'])).length, 3);
});

test('computeBlank：手动挖空优先、自动定位、无例句兜底', () => {
  const text = 'The government introduced a series of policies.';
  const start = text.indexOf('introduced');
  const end = start + 'introduced a series of policies'.length;
  const manual = computeBlank({ text, blank_start: start, blank_end: end, blank_source: 'manual' }, { focus_en: 'introduced a series of policies' });
  assert.equal(manual.blanked, true);
  assert.equal(manual.manual, true);
  assert.equal(manual.expected, 'introduced a series of policies');

  const auto = computeBlank({ text: 'He abandoned the car.' }, { focus_blocks: '["abandoned"]', focus_en: 'abandon' });
  assert.equal(auto.blanked, true);
  assert.equal(auto.expected.toLowerCase(), 'abandoned');

  const fallback = computeBlank(null, { focus_en: 'abandon' });
  assert.equal(fallback.blanked, false);
  assert.equal(fallback.expected, 'abandon');
});

test('focusTarget：优先 word 块拼接，回退 focus_en', () => {
  assert.equal(focusTarget({ focus_blocks: '["take","measures"]', focus_en: 'take measures' }), 'take measures');
  assert.equal(focusTarget({ focus_en: 'abandon' }), 'abandon');
});

test('isPhraseCard：只看 focus_en 形态，不受 card_kind 脏数据影响', () => {
  const { isPhraseCard, cardKindOf } = require('../src/main/english/practice/quizFilters.js');

  // 单词：即使 card_kind 被写成 phrase，也必须判成 word
  for (const word of ['abandon', 'witness', 'soundtrack', 'inducing', 'slept', 'alleviate']) {
    assert.equal(isPhraseCard({ focus_en: word, card_kind: 'phrase' }), false, word);
    assert.equal(cardKindOf({ focus_en: word, card_kind: 'phrase' }), 'word', word);
  }

  // 词组：多词一律算词组
  for (const phrase of ['take measures', 'turn down', 'an increasing number of + 名词', 'place a high priority on...']) {
    assert.equal(isPhraseCard({ focus_en: phrase, card_kind: 'word' }), true, phrase);
  }

  // 句型：单词形态但带占位符/省略号，算词组
  for (const pattern of ['symbolize...', 'exceed...', 'X features...', 'enable X to do', 'become increasingly + adj.']) {
    assert.equal(isPhraseCard({ focus_en: pattern }), true, pattern);
  }

  // 兜底：空值不抛错，按单词处理
  assert.equal(isPhraseCard({}), false);
  assert.equal(isPhraseCard(null), false);
  assert.equal(cardKindOf({ focus_en: '  ' }), 'word');

  // 连字符词不该被 X/Y 占位符规则误伤
  assert.equal(isPhraseCard({ focus_en: 'x-ray' }), false);
});

test('filterCards：kinds 过滤对脏 card_kind 数据仍然正确', () => {
  // 真实库的典型形态：4394 张卡 card_kind 全是 phrase，其中大量是单词
  const dirty = [
    { id: 'w1', deck_id: 'd1', card_kind: 'phrase', focus_en: 'soundtrack' },
    { id: 'w2', deck_id: 'd1', card_kind: 'phrase', focus_en: 'inducing' },
    { id: 'p1', deck_id: 'd1', card_kind: 'phrase', focus_en: 'take measures' },
    { id: 'p2', deck_id: 'd1', card_kind: 'phrase', focus_en: 'X features...' },
  ];
  assert.deepEqual(filterCards(dirty, { kinds: ['word'] }).map((c) => c.id), ['w1', 'w2']);
  assert.deepEqual(filterCards(dirty, { kinds: ['phrase'] }).map((c) => c.id), ['p1', 'p2']);
  assert.deepEqual(filterCards(dirty, { kinds: ['word', 'phrase'] }).map((c) => c.id), ['w1', 'w2', 'p1', 'p2']);
});
test('looksLikeSentence：例句等于词条 / 选项表 / 词数过少都不算句子', () => {
  // 真实库最常见的脏形态：answer_en 直接就是 focus_en
  assert.equal(looksLikeSentence('temptation', 'temptation'), false);
  assert.equal(looksLikeSentence('Temptation', 'temptation'), false, '大小写不同也是同一个词');
  assert.equal(looksLikeSentence('  ', 'temptation'), false);
  assert.equal(looksLikeSentence('a cat', 'cat'), false, '少于三个词');

  // 选词填空选项表被误当例句
  assert.equal(
    looksLikeSentence('A)alleviate I)loose B)clarity J)majestic C)cognitive K)mandatory', 'alleviate'),
    false,
  );

  // 真正的句子
  assert.equal(
    looksLikeSentence('He could not resist the temptation to check his phone.', 'temptation'),
    true,
  );
  // 词组卡：词条带空格时同样按整串比较
  assert.equal(looksLikeSentence('take measures', 'take measures'), false);
  assert.equal(
    looksLikeSentence('The city decided to take measures against noise pollution.', 'take measures'),
    true,
  );
});

test('looksLikeWrittenSentence：短语不算例句，短句带标点也算', () => {
  // 真实踩到的坑：AI 给了个搭配就当例句写进词库
  assert.equal(looksLikeWrittenSentence('the biology of the whale', 'biology'), false);
  assert.equal(looksLikeWrittenSentence('economic theory', 'economic'), false);
  assert.equal(looksLikeWrittenSentence('a line of trees', 'line'), false);

  assert.equal(looksLikeWrittenSentence('He is a doctor.', 'doctor'), true, '短句带句号算句子');
  assert.equal(looksLikeWrittenSentence('Anybody will do.', 'anybody'), true, '三词短句带句号也要留下');
  assert.equal(looksLikeWrittenSentence('a pair of socks', 'sock'), false, '搭配不是句子');
  assert.equal(
    looksLikeWrittenSentence('Energy conservation reduces your fuel bills and helps the environment.', 'conservation'),
    true,
  );
  assert.equal(looksLikeWrittenSentence('', 'biology'), false);
});

test('hasUsableExample：按 focus_target 判定，focus_blocks 也认', () => {
  assert.equal(hasUsableExample({ focus_en: 'temptation', answer_en: 'temptation' }), false);
  assert.equal(
    hasUsableExample({ focus_en: 'temptation', answer_en: 'He could not resist the temptation to check his phone.' }),
    true,
  );
  // focus_blocks 拼出来的词组
  assert.equal(
    hasUsableExample({
      focus_en: '',
      focus_blocks: JSON.stringify(['take', 'measures']),
      answer_en: 'The city decided to take measures against noise pollution.',
    }),
    true,
  );
  // 没有 focus 也没有 focus_blocks 时，focusTarget 会回退成 answer_en，两者相等 → 不算有例句
  assert.equal(hasUsableExample({ answer_en: 'The city decided to take measures.' }), false);
  assert.equal(hasUsableExample(null), false);
});
