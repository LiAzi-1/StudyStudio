'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sentenceAround, locateWithContext, zhScore, normalizeZh } = require('../src/shared/paperText.js');
const { nameForPaper } = require('../src/main/english/paper/decks.js');
const {
  buildSourceLabel, stripAbsolutePath, normalizeTitle, normalizeText, sanitizeDeckName,
} = require('../src/main/english/paper/normalize.js');
const { ZH_CORRECT, ZH_PARTIAL, SETTINGS_KEYS, clampSetting } = require('../src/main/english/paper/constants.js');
const { joinPdfLines, layoutPdfArticlePage, orderPdfPageParagraphs } = require('../src/main/english/paper/extract.js');

test('PDF 断行：行尾连字符恢复单词，普通换行补空格', () => {
  assert.equal(
    joinPdfLines(['The policy has unintended conse-', 'quences for rural schools.']),
    'The policy has unintended consequences for rural schools.',
  );
  assert.equal(joinPdfLines(['Recent years have', 'witnessed changes.']), 'Recent years have witnessed changes.');
  assert.equal(joinPdfLines(['well-', 'Known fact']), 'well- Known fact');
  // 复合词在连字符处断行时保留连字符
  assert.equal(joinPdfLines(['growth at a faster-than-', 'exponential rate']), 'growth at a faster-than-exponential rate');
  assert.equal(joinPdfLines(['a below-replacement-', 'fertility regime']), 'a below-replacement-fertility regime');
});

test('外刊 PDF 双栏：全宽标题/副标题在前，先左栏后右栏；首字下沉并回、上标引用剔除、缩进分段', () => {
  const item = (str, x, y, width, font = 8.5) => ({ str, width, height: font, transform: [font, 0, 0, font, x, y] });
  const items = [
    // 页脚与页眉（应被过滤）
    item('Science', 37, 16.5, 27, 8),
    item('173', 543, 16.5, 14, 8),
    item('BOOKS ET AL.', 37, 732.2, 62, 8),
    // 全宽标题与拆分在同一行的副标题
    item('Demographic doomsday misses the mark', 93.6, 251.9, 406.7, 25),
    item('A dire prediction published in', 39.3, 233.9, 133.3, 12),
    item('Science', 174.8, 233.9, 35.6, 12),
    item('in 1960 anticipated a singularity', 212.6, 233.9, 342.1, 12),
    // 左栏：首字下沉 F + 5 行缩进绕排，随后正常行
    item('F', 35.2, 142.5, 33, 70),
    item('riday the 13th of November 2026 carries no particular sig-', 71.7, 184.5, 219.3),
    item('nificance of the event and more', 71.7, 174, 219.3),
    item('text follows on this line', 71.7, 163.5, 219.3),
    item('and then continues here', 71.7, 153, 219.3),
    item('with a final wrapped line.', 71.7, 142.5, 219.3),
    item('The paragraph ends here.', 37, 132, 254),
    item('Second left paragraph starts indented.', 46, 100.5, 245),
    item('and continues on this line.', 37, 90, 254),
    item('final line of left column that continues', 37, 58.5, 254),
    // 右栏：顶部接左栏末句，随后缩进新段；行首 / 行内上标引用应被剔除
    item('the sentence from the left column end.', 303, 184.5, 254),
    item('A new paragraph in right column', 312, 174, 245),
    item('with a superscript marker inside', 303, 163.5, 254),
    item('12', 420, 164, 8, 5.2),
    item('the line. The right column ends here.', 303, 153, 254),
    item('6', 303.1, 144.2, 6, 5.5),
    item('Superscript paragraph starts indented.', 312, 142.5, 245),
    item('and it ends here.', 303, 132, 254),
  ];
  const layout = layoutPdfArticlePage(items, { width: 594, height: 756 });
  assert.ok(layout.columns, '应识别为双栏');
  const paragraphs = orderPdfPageParagraphs(layout);
  assert.deepEqual(paragraphs.map((p) => p.text), [
    'Demographic doomsday misses the mark',
    'A dire prediction published in Science in 1960 anticipated a singularity',
    'Friday the 13th of November 2026 carries no particular significance of the event and more text follows on this line and then continues here with a final wrapped line. The paragraph ends here.',
    'Second left paragraph starts indented. and continues on this line.',
    'final line of left column that continues',
    'the sentence from the left column end.',
    'A new paragraph in right column with a superscript marker inside the line. The right column ends here.',
    'Superscript paragraph starts indented. and it ends here.',
  ]);
  assert.deepEqual(paragraphs.map((p) => p.col), ['full', 'full', 'left', 'left', 'left', 'right', 'right', 'right']);
  assert.deepEqual(paragraphs.map((p) => p.colEnd), [false, true, false, false, true, false, false, true]);
  assert.ok(!paragraphs.some((p) => /Science 173|BOOKS|^6 |12 /.test(p.text)));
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