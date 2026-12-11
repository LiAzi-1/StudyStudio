'use strict';

const test = require('node:test');
const assert = require('node:assert');

const load = () => import('../src/renderer/mobile/markdown.mjs');

test('markdown: 块级解析（标题/列表/引用/代码/段落）', async () => {
  const { parseMarkdownBlocks } = await load();
  const blocks = parseMarkdownBlocks([
    '# 标题',
    '',
    '- 第一项',
    '- 第二项',
    '',
    '1. 步骤一',
    '2. 步骤二',
    '',
    '> 引用一句',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    '普通段落',
  ].join('\n'));

  assert.deepStrictEqual(blocks.map((block) => block.type), [
    'heading', 'ul', 'ol', 'quote', 'code', 'paragraph',
  ]);
  assert.strictEqual(blocks[0].level, 1);
  assert.strictEqual(blocks[0].text, '标题');
  assert.deepStrictEqual(blocks[1].items, ['第一项', '第二项']);
  assert.deepStrictEqual(blocks[2].items, ['步骤一', '步骤二']);
  assert.strictEqual(blocks[3].text, '引用一句');
  assert.strictEqual(blocks[4].lang, 'js');
  assert.strictEqual(blocks[4].text, 'const a = 1;');
  assert.strictEqual(blocks[5].text, '普通段落');
});

test('markdown: 行内转义与粗体/行内代码/链接', async () => {
  const { inlineMarkup } = await load();
  assert.strictEqual(inlineMarkup('a **b** `c`'), 'a <strong>b</strong> <code>c</code>');
  assert.strictEqual(inlineMarkup('<script>alert(1)</script>'),
    '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.ok(inlineMarkup('[文档](https://example.com)').includes('href="https://example.com"'));
  assert.strictEqual(inlineMarkup('x *y* z'), 'x <em>y</em> z');
});