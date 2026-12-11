'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('seedSlots：单词与词组首字母预填，其余为槽位', async () => {
  const { seedSlots } = await import('../src/shared/quizMask.mjs');
  assert.equal(seedSlots('', 'witness'), 'w______');
  assert.equal(seedSlots('', 'give up'), 'g___ u_');
  assert.equal(seedSlots('', ''), '');
});

test('seedSlots：保留 L1 已输入内容并对齐词间空格', async () => {
  const { seedSlots } = await import('../src/shared/quizMask.mjs');
  assert.equal(seedSlots('giv', 'give up'), 'giv_ u_');
  assert.equal(seedSlots('give', 'give up'), 'give u_');
  assert.equal(seedSlots('give u', 'give up'), 'give u_');
  assert.equal(seedSlots('give up', 'give up'), 'give up');
  assert.equal(seedSlots('_a_b_', 'ab'), 'ab');
});

test('nextEmptySlot：返回第一个未填槽位', async () => {
  const { nextEmptySlot } = await import('../src/shared/quizMask.mjs');
  assert.equal(nextEmptySlot('g___ u_'), 1);
  assert.equal(nextEmptySlot('give up'), -1);
  assert.equal(nextEmptySlot(''), -1);
});

test('groupMaskTokens：完整单词不换行且保留原字符索引', async () => {
  const { groupMaskTokens } = await import('../src/shared/quizMask.mjs');
  const groups = groupMaskTokens('accessible give up');
  assert.deepEqual(groups.map((group) => group.tokens.map((token) => token.char).join('')), [
    'accessible', ' ', 'give', ' ', 'up',
  ]);
  assert.deepEqual(groups[0].tokens.map((token) => token.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(groups.flatMap((group) => group.tokens).map((token) => token.char).join(''), 'accessible give up');
});

test('小测 preload 暴露实时可抽统计接口', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(preload, /coverage:\s*\(payload\)\s*=>\s*ipcRenderer\.invoke\(["']quiz:coverage["'],\s*payload\)/);
});