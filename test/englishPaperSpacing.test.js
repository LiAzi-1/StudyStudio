'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('丢空格修复：标点后、括号前后、粘连单词补空格，不改原字符', async () => {
  const { repairSpacing } = await import('../src/shared/paperSpacing.mjs');
  assert.equal(
    repairSpacing('The TreeThat Owns Itself A)In the city of Athens,Georgia,there exists a landmark.'),
    'The Tree That Owns Itself A)In the city of Athens, Georgia, there exists a landmark.',
  );
  assert.equal(
    repairSpacing('a Club(who\'d tended to the tree before its death)tracked down a nut.'),
    'a Club (who\'d tended to the tree before its death) tracked down a nut.',
  );
  assert.equal(repairSpacing('been“100% renewable”can help'), 'been “100% renewable” can help');
  assert.equal(repairSpacing('music 26stress and 28in thinking'), 'music 26 stress and 28 in thinking');
});

test('丢空格修复：题号与选项标号保持粘连，保证解析正则仍能命中', async () => {
  const { repairSpacing } = await import('../src/shared/paperSpacing.mjs');
  const fixed = repairSpacing('46.What is the factor? A)Slack style C)Risk. B)Culture. D)Blocked talk. 47.What does it mean?');
  assert.ok(fixed.includes('46.What'));
  assert.ok(fixed.includes('47.What'));
  assert.ok(fixed.includes('A)Slack'));
  const numbers = [...fixed.matchAll(/(?:^|\s)(\d{2})\.(?=[A-Z])/g)].map((m) => m[1]);
  assert.deepEqual(numbers, ['46', '47']);
  const bank = repairSpacing('A)alleviate I)loose B)clarity J)majestic C)cognitive K)mandatory D)composers L)recover E)hurt M)significantly F)inhibiting N)soothing G)interrogation O)wards H)intrinsically');
  const letters = [...bank.matchAll(/(?:^|\s)([A-O])\s*\)/g)].map((m) => m[1]);
  assert.equal(letters.length, 15);
});

test('丢空格修复：缩写、小数、百分比、序数、驼峰词不误拆', async () => {
  const { repairSpacing } = await import('../src/shared/paperSpacing.mjs');
  assert.equal(repairSpacing('the U.S.rate is 3.5 percent, e.g.something'), 'the U.S. rate is 3.5 percent, e.g. something');
  assert.equal(repairSpacing('rose 11.5% since 1906, about 28th place'), 'rose 11.5% since 1906, about 28th place');
  assert.equal(repairSpacing('YouTube videos by J.K. Rowling'), 'YouTube videos by J.K. Rowling');
  assert.equal(repairSpacing('W.H.Jackson and Ph.D. students'), 'W.H. Jackson and Ph.D. students');
});

test('丢空格修复：幂等，展示下标与原文下标可双向映射', async () => {
  const { repairSpacing, repairSpacingWithMap } = await import('../src/shared/paperSpacing.mjs');
  const raw = 'A)In Athens,Georgia,there exists a TreeThat owns itself.Because of this,it is famous.';
  const { text, map, inverse } = repairSpacingWithMap(raw);
  assert.equal(repairSpacing(text), text);
  assert.equal(map.length, text.length + 1);
  assert.equal(inverse.length, raw.length + 1);
  // 原文每个字符在展示文本里的位置逐字一致
  for (let i = 0; i < raw.length; i += 1) assert.equal(text[inverse[i]], raw[i]);
  // 展示下标 -> 原文下标
  assert.equal(map[text.length], raw.length);
  // 选 "Athens, Georgia"（展示文本含插入空格）能换算回原文 "Athens,Georgia"
  const start = text.indexOf('Athens');
  const end = start + 'Athens, Georgia'.length;
  assert.equal(raw.slice(map[start], map[end]), 'Athens,Georgia');
  // 标记 "Tree That" 原文偏移映射到展示偏移后，切出来的就是修好空格的文本
  const rawStart = raw.indexOf('TreeThat');
  const rawEnd = rawStart + 'TreeThat'.length;
  assert.equal(text.slice(inverse[rawStart], inverse[rawEnd]), 'Tree That');
});
