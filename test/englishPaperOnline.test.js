'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const online = require('../src/main/english/paper/online.js');
const enrich = require('../src/main/english/paper/enrich.js');

test('DictionaryAPI 解析：音标、词性、释义、例句', () => {
  const parsed = online.parseDictionaryApi([{
    word: 'abandon',
    phonetic: '/əˈbændən/',
    phonetics: [{ text: '/əˈbændən/' }, { text: '/əˈbændn̩/' }],
    meanings: [{
      partOfSpeech: 'verb',
      definitions: [
        { definition: 'To give up control.', example: 'He abandoned the car.' },
        { definition: 'To leave behind.' },
      ],
    }],
  }]);
  assert.deepEqual(parsed.phonetics, ['/əˈbændən/', '/əˈbændn̩/']);
  assert.equal(parsed.definitions[0].pos, 'verb');
  assert.equal(parsed.definitions[0].en, 'To give up control.');
  assert.equal(parsed.examples[0].en, 'He abandoned the car.');
  assert.equal(parsed.examples[0].source, 'dictionaryapi');
});

test('DictionaryAPI 解析：空 / 非法输入不抛异常', () => {
  assert.deepEqual(online.parseDictionaryApi(null), { phonetics: [], definitions: [], examples: [] });
  assert.deepEqual(online.parseDictionaryApi([{ meanings: 'bad' }]).definitions, []);
});

test('剑桥 HTML 解析：音标去重、英文释义、例句去标签', () => {
  const html = `
    <span class="pron dpron">/<span class="ipa dipa lpr-2 lpl-1">əˈbæn.dən</span>/</span>
    <span class="ipa dipa">əˈbæn.dən</span>
    <div class="def ddef_d db">to leave a <a class="query">place</a>, thing, or person</div>
    <span class="eg deg">We had to abandon the <a class="query">car</a>.</span>
  `;
  const parsed = online.parseCambridge(html);
  assert.deepEqual(parsed.phonetics, ['/əˈbæn.dən/']);
  assert.equal(parsed.definitions[0].en, 'to leave a place , thing, or person');
  assert.equal(parsed.examples[0].en, 'We had to abandon the car .');
  assert.equal(parsed.examples[0].source, 'cambridge');
});

test('剑桥 HTML 解析：页面无词条时返回空结构', () => {
  const parsed = online.parseCambridge('<div>No results found</div>');
  assert.deepEqual(parsed.phonetics, []);
  assert.deepEqual(parsed.definitions, []);
  assert.deepEqual(parsed.examples, []);
});

test('有道 HTML 解析：英式音标与中文释义', () => {
  const html = `
    <span class="pronounce">英<span class="phonetic">[əˈbændən]</span></span>
    <span class="pronounce">美<span class="phonetic">[əˈbændən]</span></span>
    <div class="trans-container">
      <ul>
        <li>v. 抛弃，遗弃；（因危险）离开</li>
        <li>n. 放任，放纵</li>
      </ul>
    </div>
  `;
  const parsed = online.parseYoudao(html);
  assert.deepEqual(parsed.phonetics, ['/əˈbændən/']);
  assert.deepEqual(parsed.translations, ['v. 抛弃，遗弃；（因危险）离开', 'n. 放任，放纵']);
});

test('音标统一格式：去括号、补斜杠、过滤异常值', () => {
  assert.equal(online.formatPhonetic('[əˈbændən]'), '/əˈbændən/');
  assert.equal(online.formatPhonetic('/əˈbæn.dən/'), '/əˈbæn.dən/');
  assert.equal(online.formatPhonetic('əˈbæn.dən'), '/əˈbæn.dən/');
  assert.equal(online.formatPhonetic(''), '');
  assert.equal(online.formatPhonetic('中文音标'), '');
});

test('例句必须包含目标词或其屈折形式', () => {
  assert.equal(enrich.containsWord('He abandoned the car.', 'abandon'), true);
  assert.equal(enrich.containsWord('They abandon hope.', 'abandon'), true);
  assert.equal(enrich.containsWord('Nothing here.', 'abandon'), false);
  assert.equal(enrich.containsWord('', 'abandon'), false);
});

test('AI 输出归一：丢弃不含目标词的例句与非法词根', () => {
  const fallback = {
    phonetic: { uk: '/ləˈkəl/', us: '' },
    translation: '本地的',
    pos: 'adj.',
    meanings: [{ pos: 'adj.', zh: '本地的' }],
    examples: [{ en: 'local example', source: 'online' }],
    roots: [],
  };
  const result = enrich.normalizeResult({
    phonetic: { uk: 'ləˈkəl', us: 'ˈloʊkl' },
    translation: '地方的；本地的',
    pos: 'adj.',
    meanings: [{ pos: 'adj.', zh: '地方的' }, { pos: '', zh: '' }],
    examples: [
      { en: 'This is a local shop.', zh: '这是一家本地商店。', source: 'cambridge' },
      { en: 'This sentence has no target.', zh: '无', source: 'ai' },
    ],
    roots: [
      { text: 'loc', type: 'root', meaning: '地方' },
      { text: 'x', type: 'bad', meaning: '非法' },
    ],
    confidence: 0.9,
  }, { word: 'local', fallback });

  assert.deepEqual(result.phonetic, { uk: '/ləˈkəl/', us: '/ˈloʊkl/' });
  assert.equal(result.translation, '地方的；本地的');
  assert.equal(result.meanings.length, 1);
  assert.equal(result.examples.length, 1);
  assert.equal(result.examples[0].source, 'cambridge');
  assert.deepEqual(result.roots, [{ text: 'loc', type: 'root', meaning: '地方' }]);
  assert.equal(result.confidence, 0.9);
});

test('AI 输出归一：例句为空时回退到抓取结果', () => {
  const fallback = {
    phonetic: { uk: '/test/', us: '' },
    translation: '测试',
    pos: 'n.',
    meanings: [],
    examples: [{ en: 'A test sentence.', source: 'youdao' }],
    roots: [],
  };
  const result = enrich.normalizeResult({ examples: [{ en: 'no match', zh: '' }] }, { word: 'test', fallback });
  assert.equal(result.examples.length, 1);
  assert.equal(result.examples[0].en, 'A test sentence.');
  assert.equal(result.examples[0].source, 'youdao');
});
test('AI 分支：配置可用时用模型结果覆盖抓取结果', async () => {
  const originalLookup = online.lookup;
  online.lookup = async () => ({
    ok: true,
    word: 'abandon',
    phonetic: { uk: '/əˈbændən/', us: '' },
    translations: ['v. 抛弃'],
    definitions: [],
    examples: [],
    sources: ['youdao'],
  });
  enrich.attach({
    aiStatus: () => ({ available: true }),
    aiComplete: async () => ({
      success: true,
      content: JSON.stringify({
        phonetic: { uk: '/əˈbændən/', us: '' },
        translation: '放弃；抛弃',
        pos: 'v.',
        meanings: [{ pos: 'v.', zh: '放弃' }],
        examples: [{ en: 'They abandon the plan.', zh: '他们放弃了计划。', source: 'ai' }],
        roots: [{ text: 'ab-', type: 'prefix', meaning: '离开' }],
        confidence: 0.92,
      }),
    }),
  });
  try {
    const result = await enrich.enrichWord({ word: 'abandon' });
    assert.equal(result.degraded, '');
    assert.equal(result.translation, '放弃；抛弃');
    assert.equal(result.examples.length, 1);
    assert.equal(result.roots[0].type, 'prefix');
    assert.deepEqual(result.sources, ['youdao']);
  } finally {
    online.lookup = originalLookup;
  }
});