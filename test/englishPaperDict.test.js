'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dict = require('../src/main/english/paper/dict.js');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const dictTmpDir = makeTmpDir('dict-test-');
const file = path.join(dictTmpDir, 'dict-test.json');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify({
  words: {
    witness: { p: 'ˈwɪtnəs', t: '目击者；证人', pos: 'n.', tag: 'cet4', frq: 1200 },
    receive: { p: '', t: '收到；接收', pos: 'v.', tag: 'cet4', frq: 800 },
    take: { t: '拿；花费', frq: 100 },
    care: { t: '关心；照料', frq: 200 },
    proper: { t: '合适的', frq: 500 },
  },
  forms: {
    witnesses: 'witness',
    received: 'receive',
    taking: 'take',
    cares: 'care',
  },
}));
dict.load(file);

test('类型推断：单词 / 词组 / 长难句', () => {
  assert.equal(dict.inferKind('witness'), 'word');
  assert.equal(dict.inferKind('take care'), 'phrase');
  assert.equal(dict.inferKind('It is irrefutable that employees know the difference between right and wrong.'), 'sentence');
});

test('查询：精确与词形', () => {
  assert.equal(dict.lookup('witness')?.t, '目击者；证人');
  assert.equal(dict.lookup('witnesses')?.word, 'witness');
  assert.equal(dict.lookup('received')?.word, 'receive');
  assert.equal(dict.lookup('unknownword'), null);
});

test('漏字母：witnes → witness，recieve → receive', () => {
  const first = dict.suggest('witnes');
  assert.equal(first[0]?.word, 'witness');
  assert.equal(first[0]?.distance, 1);
  const swapped = dict.suggest('recieve');
  assert.equal(swapped[0]?.word, 'receive');
});

test('自动修正：唯一高频候选；专有名词不自动', () => {
  const fixed = dict.validate('witnes');
  assert.equal(fixed.autoCorrect, true);
  assert.equal(fixed.corrected, 'witness');
  assert.equal(fixed.gloss?.translation, '目击者；证人');

  const proper = dict.validate('Witnes');
  assert.equal(proper.autoCorrect, false);
  assert.equal(proper.corrected, 'Witnes');
  assert.ok(proper.suggestions.length >= 1);
});

test('词组与长难句：未收录词组不再拼单词伪释义，长难句不纠错', () => {
  const phrase = dict.validate('take care');
  assert.equal(phrase.kind, 'phrase');
  // 未收录为整条词条的多词短语，不再把 take/care 的单词释义拼成「take: 拿…」这种伪翻译；
  // 真正的短语释义由在线词典按整条查询获得，本地查不到就先留空。
  assert.equal(phrase.gloss, null);
  const sentence = dict.validate('It is irrefutable that employees know the difference between right and wrong.');
  assert.equal(sentence.kind, 'sentence');
  assert.equal(sentence.autoCorrect, false);
  assert.equal(sentence.corrected, 'It is irrefutable that employees know the difference between right and wrong.');
});