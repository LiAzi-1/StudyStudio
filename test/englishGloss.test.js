'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { cleanText, stripGloss } = require('../src/main/english/phrase/clean.js');
const dict = require('../src/main/english/paper/dict.js');

test('stripGloss：去掉领域标签 [医]/[计] 与字面 \\n 噪声', () => {
  assert.equal(stripGloss('[计] 优化'), '优化');
  assert.equal(stripGloss('a. 应用的 [机] 应用的; 应用, 申请'), 'a. 应用的 应用的; 应用, 申请');
  // 字面反斜杠 n（ECDICT 常见）应被压成空格
  assert.equal(stripGloss('v. 是, 表示, 在\\n[计] 后端, 总线允许'), 'v. 是, 表示, 在 后端, 总线允许');
  // 普通中文不受影响
  assert.equal(stripGloss('vt. 减轻, 缓解'), 'vt. 减轻, 缓解');
  // 括注（非领域标签）不应被误删（NFKC 会规范全角括号，内容仍在）
  assert.ok(cleanText('n. 装备（多用于正式文体）').includes('多用于正式文体'));
});

test('dict.translateOf：多词短语不再拼「词: 释义」伪翻译', () => {
  if (!dict.isReady()) return; // 词典文件缺失时跳过（CI 无 D 盘数据）
  // 未收录为整条词条的多词短语 → 返回 null，绝不把 be/known/as 的单词释义拼起来塞给短语
  assert.equal(dict.translate('be known as'), null);
  assert.equal(dict.translate('be recognized as'), null);
  // 单词语义正常、且已清洗领域标签与字面换行
  const be = dict.translate('be');
  assert.ok(be && be.translation);
  assert.ok(!/\[计\]/.test(be.translation));
  assert.ok(!/\\n/.test(be.translation));
});
