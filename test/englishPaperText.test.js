'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sentenceAround, locateWithContext, zhScore, normalizeZh } = require('../src/shared/paperText.js');
const { nameForPaper } = require('../src/main/english/paper/decks.js');
const {
  buildSourceLabel, stripAbsolutePath, normalizeTitle, normalizeText, sanitizeDeckName,
} = require('../src/main/english/paper/normalize.js');
const { ZH_CORRECT, ZH_PARTIAL, SETTINGS_KEYS, clampSetting } = require('../src/main/english/paper/constants.js');
const { joinPdfLines } = require('../src/main/english/paper/extract.js');

test('PDF 断行：行尾连字符恢复单词，普通换行补空格', () => {
  assert.equal(
    joinPdfLines(['The policy has unintended conse-', 'quences for rural schools.']),
    'The policy has unintended consequences for rural schools.',
  );
  assert.equal(joinPdfLines(['Recent years have', 'witnessed changes.']), 'Recent years have witnessed changes.');
  assert.equal(joinPdfLines(['well-', 'Known fact']), 'well- Known fact');
});

test('句子切分：缩写与小数不误切', () => {
  const text = 'Mr. Smith said the U.S. rate is 3.5 percent. Next sentence.';
  const first = sentenceAround(text, 0, 3);
  assert.equal(first.text, 'Mr. Smith said the U.S. rate is 3.5 percent.');
  const second = sentenceAround(text, text.indexOf('Next'), text.indexOf('Next') + 4);
  assert.equal(second.text, 'Next sentence.');
});

test('句子切分：中文句号与引号', () => {
  const text = '“这是第一句。”第二句在这里。';
  const result = sentenceAround(text, 1, 3);
  assert.ok(result.text.startsWith('“这是第一句。'));
});

test('定位：唯一命中返回下标，多条命中返回 null', () => {
  assert.equal(locateWithContext('abc def', 'def', 0), 4);
  assert.equal(locateWithContext('x y x y', 'x', 0), null);
});

test('中文相似度：Dice 边界', () => {
  assert.equal(zhScore('', '参考'), 0);
  assert.equal(zhScore('他见证了变化', '他见证了变化'), 1);
  const partial = zhScore('他目睹了这一变化', '他见证了这次变化');
  assert.ok(partial > 0 && partial < 1);
  assert.equal(normalizeZh(' 这，是。测试！ ').includes('，'), false);
});
test('定位：上下文收窄到唯一命中', () => {
  const text = 'the first witness and the second witness';
  const second = text.lastIndexOf('witness');
  assert.equal(locateWithContext(text, 'witness', second), second);
  assert.equal(locateWithContext(text, 'witness', 0), null);
});

test('命名：基准、后 4 位、短哈希、非法字符、长度与全局名', () => {
  const paper = { id: 'paper_1234abcd', title: '2023年6月CET-6' };
  assert.equal(nameForPaper(paper, { existingNames: [] }), '真题卷 · 2023年6月CET-6');
  assert.equal(
    nameForPaper(paper, { existingNames: [{ name: '真题卷 · 2023年6月CET-6', paperId: 'other', deckKind: 'paper' }] }),
    '真题卷 · 2023年6月CET-6 · abcd',
  );
  const third = nameForPaper(paper, {
    existingNames: [
      { name: '真题卷 · 2023年6月CET-6', paperId: 'other', deckKind: 'paper' },
      { name: '真题卷 · 2023年6月CET-6 · abcd', paperId: 'other2', deckKind: 'paper' },
    ],
  });
  assert.ok(third.length <= 60);
  assert.ok(/[0-9a-z]{4} · [0-9a-f]{2}$/.test(third), third);

  const dirty = nameForPaper({ id: 'paper_x', title: 'A/B\\C:D*E?F"G<H>I|J' }, { existingNames: [] });
  assert.ok(!/[\\/:*?"<>|]/.test(dirty));

  const long = nameForPaper({ id: 'paper_y', title: 'T'.repeat(120) }, { existingNames: [] });
  assert.ok(long.length <= 60);
  assert.ok(long.startsWith('真题卷 · '));

  assert.equal(nameForPaper({ id: 'paper_z', title: '' }, { existingNames: [] }), '真题卷 · 未命名试卷');
  assert.notEqual(nameForPaper({ id: 'paper_z', title: '' }, { existingNames: [] }), '真题卷');
});

test('出处 label：≤200、含标题与位置、绝对路径剥离', () => {
  const label = buildSourceLabel({ title: '模拟卷', blockLabel: 'Reading', paragraphOrdinal: 3, questionNo: 46 });
  assert.equal(label, '模拟卷 · Reading · 第 3 段 · 第 46 题');
  assert.ok(buildSourceLabel({ title: 'X'.repeat(300) }).length <= 200);
  assert.equal(buildSourceLabel({}), '出处未知');

  const stripped = stripAbsolutePath('C:\\Users\\a\\paper.pdf');
  assert.equal(stripped.value, 'paper.pdf');
  assert.equal(stripped.stripped, true);
  assert.equal(stripAbsolutePath('paper.pdf').stripped, false);
});

test('归一：标题忽略标点与全半角，正文保留内部标点', () => {
  assert.equal(normalizeTitle('CET-6 真题'), normalizeTitle('CET6真题'));
  assert.equal(normalizeText('  “Hello,  world!”  '), 'Hello, world!');
  assert.ok(normalizeText('a, b. c').includes(','));
});

test('阈值：Dice 档位常量与钳制', () => {
  assert.equal(ZH_CORRECT, 0.85);
  assert.equal(ZH_PARTIAL, 0.6);
  assert.equal(SETTINGS_KEYS.paper_zh_correct_ratio.defaultValue, 0.85);
  assert.equal(SETTINGS_KEYS.paper_zh_partial_ratio.defaultValue, 0.6);
  assert.equal(clampSetting('paper_zh_correct_ratio', 0.99), 0.95);
  assert.equal(clampSetting('paper_zh_partial_ratio', 0.1), 0.4);
  assert.ok(zhScore('完全一致', '完全一致') >= ZH_CORRECT);
  assert.ok(zhScore('短', '完全不搭') < ZH_PARTIAL);
  assert.equal(clampSetting('unknown_key', 42), 42);
  assert.ok(sanitizeDeckName('  真题卷   ·   标题  ').includes('真题卷 · 标题'));
});