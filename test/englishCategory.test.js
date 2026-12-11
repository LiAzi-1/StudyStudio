'use strict';
const test = require('node:test');
const assert = require('node:assert');
const category = require('../src/main/english/category.js');

test('救命词 B 类（备注写「尽量会拼写」）默认归写作词汇', () => {
  const result = category.classifyCard({
    focus_en: 'vicious',
    card_kind: 'word',
    hint_zh: 'adj. 恶毒的、有强烈攻击性的;残酷凶猛的',
    tag: 'B尽量会拼写 · 六级',
  });
  assert.equal(result.primary, 'writing');
  assert.deepEqual(result.categories, ['writing']);
  assert.match(result.reason, /拼写/);
});

test('救命词 C/D 类（认个大概 / 低优先级）仍归生词', () => {
  const c = category.classifyCard({ focus_en: 'cherry', card_kind: 'word', tag: 'C认个大概 · 四级+六级', hint_zh: 'n. 樱桃' });
  assert.equal(c.primary, 'new');
  const d = category.classifyCard({ focus_en: 'microphone', card_kind: 'word', tag: 'D低优先级', hint_zh: 'n. 麦克风' });
  assert.equal(d.primary, 'new');
});

test('标注了「熟词僻义」的卡归僻义，且同时保留写作标签', () => {
  const result = category.classifyCard({
    focus_en: 'vicious',
    card_kind: 'word',
    tag: 'B尽量会拼写 · 六级',
    alternatives_en: '熟词僻义:a vicious cycle 指坏结果反过来加重原问题',
  });
  assert.equal(result.primary, 'rare', '僻义优先做主分类');
  assert.deepEqual([...result.categories].sort(), ['rare', 'writing']);
});

test('词组与句型按形态判定，不靠 card_kind 的历史脏值', () => {
  assert.equal(category.classifyCard({ focus_en: 'turn down', card_kind: 'phrase' }).primary, 'phrase');
  assert.equal(category.classifyCard({ focus_en: 'take measures' }).primary, 'phrase', '带空格即词组');
  assert.equal(category.classifyCard({ focus_en: 'Recent years have witnessed + 名词' }).primary, 'phrase', '带占位符算句型');
  assert.equal(category.classifyCard({ focus_en: 'The development of X has promoted...' }).primary, 'phrase');
  assert.equal(category.classifyCard({ focus_en: 'soundtrack', card_kind: 'word' }).primary, 'new');
});

test('释义里的「建议/提出」不算写作线索，避免半个词库变写作词汇', () => {
  const result = category.classifyCard({
    focus_en: 'suggest',
    card_kind: 'word',
    hint_zh: 'vt. 建议, 提出, 暗示',
    tag: 'D低优先级 · 四级+六级',
  });
  assert.equal(result.primary, 'new');
});

test('辨析备注里的「强调」不再误判成写作词汇', () => {
  const result = category.classifyCard({
    focus_en: 'eligible',
    card_kind: 'word',
    tag: 'D低优先级 · 六级',
    pitfall: 'qualified 常强调具备能力、证书或专业资格;eligible 更常说明符合条件',
  });
  assert.equal(result.primary, 'new');
});

test('备注写明「写作」的仍归写作词汇', () => {
  const result = category.classifyCard({
    focus_en: 'play a vital role in',
    tag: '写作句型',
    hint_zh: '在……中起关键作用',
  });
  assert.equal(result.primary, 'phrase', '词组优先于写作');
  assert.ok(result.categories.includes('writing'));

  const word = category.classifyCard({ focus_en: 'prioritize', card_kind: 'word', hint_zh: 'v. 优先考虑', tag: '写作' });
  assert.equal(word.primary, 'writing');
});

test('分类优先级：僻义 > 词组 > 写作 > 生词', () => {
  assert.deepEqual(category.CATEGORY_PRIORITY, ['rare', 'phrase', 'writing', 'new']);
  const result = category.classifyCard({
    focus_en: 'in the long run',
    tag: 'B尽量会拼写',
    hint_zh: '从长远看（引申义）',
  });
  assert.equal(result.primary, 'rare');
});

test('categorySql 同时认 primary_category 与多标签', () => {
  const { clause, params } = category.categorySql('writing');
  assert.match(clause, /primary_category = \?/);
  assert.match(clause, /categories/);
  assert.deepEqual(params, ['writing', '%"writing"%']);
  assert.equal(category.categorySql('').clause, '');
  assert.equal(category.categorySql('bogus').clause, '');
});

test('cardInCategory 认多标签，未选分类时全通过', () => {
  assert.equal(category.cardInCategory({ primary_category: 'rare', categories: ['rare', 'writing'] }, ['writing']), true);
  assert.equal(category.cardInCategory({ primary_category: 'new', categories: ['new'] }, ['writing']), false);
  assert.equal(category.cardInCategory({ primary_category: 'new' }, []), true);
  assert.equal(category.cardInCategory({ primary_category: 'new', categories: '["writing"]' }, ['writing']), true, '兼容 JSON 字符串');
});
