'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractJsonArray, buildDrafts, extractDrafts } = require('../src/main/english/phrase/aiImport.js');

test('extractJsonArray：解析代码块包裹的数组', () => {
  const list = extractJsonArray('```json\n[{"focus":"take measures","blocks":["take","measures"]}]\n```');
  assert.equal(list.length, 1);
  assert.equal(list[0].focus, 'take measures');
});

test('extractJsonArray：解析对象包裹的 cards', () => {
  const list = extractJsonArray('{"cards":[{"focus":"abandon","blocks":["abandon"]}]}');
  assert.equal(list.length, 1);
});

test('buildDrafts：按校验结果区分 ready / needsReview', () => {
  const built = buildDrafts([
    { focus: 'in recent years X has continued to grow', blocks: ['has continued to grow', 'in recent years'], hint: '近年来' },
    { focus: 'in recent years X has continued to', blocks: ['in years', 'has continued', 'in recent'] },
  ]);
  assert.equal(built.summary.total, 2);
  assert.equal(built.summary.ready, 1);
  assert.equal(built.summary.needsReview, 1);
  assert.equal(built.drafts[0].status, 'ready');
  assert.equal(built.drafts[1].status, 'needsReview');
});

test('extractDrafts：AI 不可用返回错误码', async () => {
  const result = await extractDrafts({ text: 'abc', aiStatus: () => ({ available: false }), aiComplete: async () => ({}) });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-P1-AI-001');
});

test('extractDrafts：mock AI 返回数组并生成草稿', async () => {
  const aiComplete = async () => ({
    success: true,
    content: '[{"focus":"take effective measures","blocks":["take","effective measures"],"hint":"采取有效措施"}]',
  });
  const result = await extractDrafts({ text: '一些文本', aiStatus: () => ({ available: true }), aiComplete });
  assert.equal(result.ok, true);
  assert.equal(result.summary.total, 1);
  assert.deepEqual(result.drafts[0].normalized.blocks, ['take', 'effective measures']);
});