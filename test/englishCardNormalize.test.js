'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCard, cleanText } = require('../src/main/english/phrase/cardNormalize.js');

test('normalizeCard：词块按原文位置排序纠正乱序', () => {
  const result = normalizeCard({
    focus: 'in recent years X has continued to grow',
    blocks: ['has continued to grow', 'in recent years'],
  });
  assert.deepEqual(result.normalized.blocks, ['in recent years', 'has continued to grow']);
  assert.equal(result.needsReview, false);
});

test('normalizeCard：拼接与模板不一致时标记待复核', () => {
  const result = normalizeCard({
    focus: 'in recent years X has continued to',
    blocks: ['in years', 'has continued to', 'in recent'],
  });
  assert.equal(result.needsReview, true);
  assert.ok(result.warnings.some((w) => w.code === 'blocks_mismatch'));
});

test('normalizeCard：剔除混入中文的词块并去重', () => {
  const result = normalizeCard({
    focus: 'take effective measures',
    blocks: ['take', '措施', 'effective', 'take'],
  });
  assert.deepEqual(result.normalized.blocks, ['take', 'effective']);
  assert.ok(result.warnings.some((w) => w.code === 'block_chinese'));
  assert.ok(result.warnings.some((w) => w.code === 'block_duplicate'));
});

test('normalizeCard：全角空白与中文标点规范化', () => {
  const result = normalizeCard({ focus: '  in recent years， X has grown  ', blocks: ['in recent years', 'has grown'] });
  assert.equal(result.normalized.focus, 'in recent years, X has grown');
  assert.equal(result.needsReview, false);
});

test('cleanText：压缩空白并统一英文标点', () => {
  assert.equal(cleanText('  a，b。c  '), 'a,b.c');
});