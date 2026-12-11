'use strict';

const test = require('node:test');
const assert = require('node:assert');

const load = () => import('../src/renderer/mobile/shadowTyping.mjs');

test('shadowTargetOf：优先固定词块，回退 focusEn', async () => {
  const { shadowTargetOf } = await load();
  assert.deepStrictEqual(
    shadowTargetOf({ focusBlocks: ['make', 'a', 'difference'], focusEn: 'make a difference' }),
    ['make', 'a', 'difference'],
  );
  assert.deepStrictEqual(shadowTargetOf({ focusEn: '  take   action  ' }), ['take', 'action']);
  assert.deepStrictEqual(shadowTargetOf({}), []);
});

test('sanitizeShadowText：过滤中文/空格并截断到目标长度', async () => {
  const { sanitizeShadowText } = await load();
  assert.strictEqual(sanitizeShadowText('abi', 'ability'), 'abi');
  assert.strictEqual(sanitizeShadowText('能力', 'ability'), '');
  assert.strictEqual(sanitizeShadowText('a b', 'ability'), 'ab');
  assert.strictEqual(sanitizeShadowText('abandonxxx', 'abandon'), 'abandon');
  assert.strictEqual(sanitizeShadowText('well-known', "well-known"), "well-known");
});

test('splitShadowInput：软键盘空格触发切词且不写入内容', async () => {
  const { splitShadowInput } = await load();
  assert.deepStrictEqual(splitShadowInput('word'), { text: 'word', commit: false });
  assert.deepStrictEqual(splitShadowInput('word '), { text: 'word', commit: true });
  assert.deepStrictEqual(splitShadowInput(' '), { text: '', commit: true });
});

test('shadowAllGreen：大小写不敏感，缺词或空目标不算完成', async () => {
  const { shadowAllGreen } = await load();
  assert.strictEqual(shadowAllGreen(['make', 'a', 'difference'], ['Make', 'a', 'difference']), true);
  assert.strictEqual(shadowAllGreen(['make', 'a'], ['make']), false);
  assert.strictEqual(shadowAllGreen(['make'], ['makex']), false);
  assert.strictEqual(shadowAllGreen([], []), false);
});

test('backspaceShadow：当前词为空时回退上一词并删除最后一个字符', async () => {
  const { backspaceShadow } = await load();
  const first = backspaceShadow(['ma'], 1);
  assert.strictEqual(first.index, 0);
  assert.deepStrictEqual(first.typed, ['m']);
  const second = backspaceShadow(['m'], 1);
  assert.strictEqual(second.index, 0);
  assert.deepStrictEqual(second.typed, ['']);
  const atStart = backspaceShadow(['m'], 0);
  assert.strictEqual(atStart.index, 0);
  assert.deepStrictEqual(atStart.typed, ['m']);
});
test('buildDisplayTokens：占位符灰字不参与输入，固定词保留顺序', async () => {
  const { buildDisplayTokens } = await load();
  const tokens = buildDisplayTokens({ focusEn: 'make a X', focusBlocks: ['make', 'a'] });
  assert.deepStrictEqual(tokens.map((token) => ({ text: token.text, ph: token.ph })), [
    { text: 'make', ph: false },
    { text: 'a', ph: false },
    { text: 'X', ph: true },
  ]);
});

test('buildDisplayTokens：优先 display_en 大小写，词块不一致时回退固定词', async () => {
  const { buildDisplayTokens } = await load();
  const display = buildDisplayTokens({
    focusEn: 'american dream',
    displayEn: 'American dream',
    focusBlocks: ['american', 'dream'],
  });
  assert.deepStrictEqual(display.map((token) => token.text), ['American', 'dream']);

  const mismatch = buildDisplayTokens({
    focusEn: 'make a X',
    focusBlocks: ['make', 'difference'],
  });
  assert.deepStrictEqual(mismatch.map((token) => token.text), ['make', 'difference']);
  assert.strictEqual(mismatch.some((token) => token.ph), false);
});