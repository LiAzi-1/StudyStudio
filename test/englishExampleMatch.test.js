'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { matchExample, lemma } = require('../src/main/english/practice/exampleMatch.js');

test('词形变化：becoming / places / introduced 可命中', () => {
  const a = matchExample({ focusEn: 'become increasingly + adj.', exampleEn: 'The trend is becoming increasingly evident.' });
  assert.equal(a.resolved, true, JSON.stringify(a));
  const b = matchExample({ focusEn: 'place a high priority on...', exampleEn: 'The government places a high priority on protection.' });
  assert.equal(b.resolved, true, JSON.stringify(b));
  const c = matchExample({ focusEn: 'introduce policies', exampleEn: 'The government has introduced a series of policies.' });
  assert.equal(c.resolved, true, JSON.stringify(c));
});

test('并列候选：introduce / issue / roll out policies 命中其中一个动词', () => {
  const result = matchExample({
    focusEn: 'introduce / issue / roll out policies',
    exampleEn: 'The government has introduced a series of policies to support the private economy.',
  });
  assert.equal(result.resolved, true, JSON.stringify(result));
  assert.ok(result.matchedCandidate.toLowerCase().includes('introduce'));
});

test('允许间隔：turn A into B 与插入修饰的主干可命中', () => {
  const result = matchExample({
    focusEn: 'turn A into B',
    exampleEn: 'Ice and snow tourism has turned the frozen landscape into an economic resource.',
  });
  assert.equal(result.resolved, true, JSON.stringify(result));
});

test('同义改写不误判：进入待人工复核而非强行命中', () => {
  const result = matchExample({
    focusEn: 'make great efforts to build...',
    exampleEn: 'China is working vigorously to build convenient living circles.',
  });
  assert.equal(result.resolved, false);
  assert.ok(result.missing.length > 0);
});

test('锚点给出例句中的真实片段', () => {
  const result = matchExample({
    focusEn: 'adopt effective measures',
    exampleEn: 'China has adopted effective measures to improve the environment.',
  });
  assert.equal(result.resolved, true);
  assert.ok(result.anchors.length >= 1);
  assert.ok(result.anchors[0].start >= 0);
  assert.ok(result.anchors[0].text.toLowerCase().includes('adopt'));
});

test('lemma 基础行为', () => {
  assert.equal(lemma('promotion'), 'promote');
  assert.equal(lemma('policies'), 'policy');
  assert.equal(lemma('taken'), 'take');
});

test('lemma 不再把原形切坏：exceed / bring / sing 不被剥成 exce / br / s', () => {
  assert.equal(lemma('exceed'), 'exceed');
  assert.equal(lemma('exceeded'), 'exceed');
  assert.equal(lemma('bring'), 'bring');
  assert.equal(lemma('brought'), 'bring');
  assert.equal(lemma('sing'), 'sing');
  assert.equal(lemma('passed'), 'pass');
  assert.equal(lemma('called'), 'call');
  assert.equal(lemma('stopped'), 'stop');
  assert.equal(lemma('running'), 'run');
});

test('名词化/时态还原：improvements / generated / contributions 命中原形考点', () => {
  const a = matchExample({
    focusEn: 'improve the ecological environment',
    exampleEn: 'Many regions have seen significant improvements in their ecological environment.',
  });
  assert.equal(a.resolved, true, JSON.stringify(a));
  const b = matchExample({
    focusEn: 'generate economic benefits',
    exampleEn: 'Lucid waters and lush mountains have generated considerable economic benefits.',
  });
  assert.equal(b.resolved, true, JSON.stringify(b));
  const c = matchExample({
    focusEn: 'contribute to...',
    exampleEn: 'China has made important contributions to global environmental protection.',
  });
  assert.equal(c.resolved, true, JSON.stringify(c));
});

test('语序不同不硬凑：主宾倒装的同义改写仍判未命中', () => {
  const result = matchExample({
    focusEn: 'strengthen core competitiveness',
    exampleEn: 'The core competitiveness of private enterprises has continued to strengthen.',
  });
  assert.equal(result.resolved, false);
  assert.ok(result.missing.length > 0);
});