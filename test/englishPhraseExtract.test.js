'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { extractPhraseCard, extractBatch } = require('../src/main/english/phrase/extract.js');
const { segmentPattern } = require('../src/main/english/phrase/segment.js');
const { splitAlternatives, isExampleLeak } = require('../src/main/english/phrase/variants.js');
const constants = require('../src/main/english/phrase/constants.js');

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((cells) => cells.some((cell) => cell));
}

function fixtureRows() {
  const file = path.join(__dirname, 'fixtures', 'english-phrase-119.csv');
  const table = parseCsv(fs.readFileSync(file, 'utf8'));
  const header = table[0];
  const alias = {
    '序号': 'no',
    '中文信息功能': 'tag',
    '中文触发词/常见说法': 'trigger',
    '推荐句型/核心表达': 'pattern',
    '可替换谓语/表达': 'alternatives',
    '英文例句': 'answer',
    '中文翻译': 'prompt',
    '避坑提醒': 'pitfall',
  };
  return table.slice(1).map((cells) => Object.fromEntries(header.map((key, index) => [alias[key] || key, cells[index] || ''])));
}

test('常量基线', () => {
  assert.equal(constants.EXTRACT_VERSION, 'extract-v1');
  assert.equal(constants.SESSION_QUESTION_LIMIT, 80);
  assert.equal(constants.PLACEHOLDER_ZH.length, 25);
  assert.equal(constants.LEAK_NGRAM, 8);
});

test('固定词块切分：占位符不进入判分', () => {
  assert.deepEqual(segmentPattern('Recent years have witnessed X entering...').blocks, ['recent years have witnessed', 'entering']);
  assert.equal(segmentPattern('+ 名词').blocks.length, 0);
  assert.deepEqual(segmentPattern('an increasing number of + 名词').blocks, ['an increasing number of']);
  assert.deepEqual(segmentPattern('place increasing priority on...').blocks, ['place increasing priority on']);
  assert.deepEqual(segmentPattern('It is ... that').blocks, ['it is', 'that']);
  assert.deepEqual(segmentPattern('be likely to do').blocks, ['be likely']);
});

test('可替换表达：整句与例句泄漏被丢弃', () => {
  const example = 'Recent years have witnessed the rapid development of China NEV industry.';
  const result = splitAlternatives('rapid development / rapid growth / more and more people choose to study abroad. / Recent years have witnessed the rapid development of China NEV industry.', { example });
  assert.ok(result.accepted.includes('rapid development'));
  assert.ok(result.accepted.includes('rapid growth'));
  assert.ok(result.dropped.some((item) => item.reason === 'sentence'));
  assert.ok(result.dropped.some((item) => item.reason === 'example_leak'));
  assert.equal(isExampleLeak(example, example), true);
  assert.equal(isExampleLeak('rapid development of China NEV industry', example), false);
});

test('抽取异常分支', () => {
  assert.equal(extractPhraseCard({ pattern: '' }).reason_code, 'E1');
  assert.equal(extractPhraseCard({ pattern: '+ 名词' }).reason_code, 'E2');
  assert.equal(extractPhraseCard({ pattern: 'a', trigger: 'a' }).extraction_status, 'rejected');
  const same = extractPhraseCard({ pattern: '近年来...发展迅速', trigger: '近年来...发展迅速' });
  assert.equal(same.extraction_status, 'needs_review');
  const sentence = extractPhraseCard({
    pattern: 'Recent years have witnessed the rapid development of China NEV industry.',
    answer: 'Recent years have witnessed the rapid development of China NEV industry.',
  });
  assert.equal(sentence.reason_code, 'E6');
});

test('119 条实测资料：ready ≥ 110 且结果为幂等', () => {
  const rows = fixtureRows();
  assert.equal(rows.length, 119);
  const first = extractBatch(rows);
  const second = extractBatch(rows);
  assert.ok(first.counts.ready >= 110, JSON.stringify(first.counts));
  assert.ok(first.counts.rejected <= 1, JSON.stringify(first.counts));
  assert.deepEqual(first.items, second.items);
  const tags = new Set(rows.map((row) => row.tag));
  assert.equal(tags.size, 106);
  assert.equal(rows.filter((row) => /[/、；;|]/.test(row.tag)).length, 0);
});