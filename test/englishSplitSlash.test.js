'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { splitSlashFocus, shareTail } = require('../src/main/english/phrase/splitSlash.js');

test('拆分 promote / advance', () => {
  assert.deepEqual(
    splitSlashFocus('promote / advance the green economy'),
    ['promote the green economy', 'advance the green economy'],
  );
});

test('拆分 develop / improve', () => {
  assert.deepEqual(
    splitSlashFocus('develop / improve the service system'),
    ['develop the service system', 'improve the service system'],
  );
});

test('拆分三个含短语动词 roll out', () => {
  assert.deepEqual(
    splitSlashFocus('introduce / issue / roll out policies'),
    ['introduce policies', 'issue policies', 'roll out policies'],
  );
});

test('短语动词 carry out 共享宾语', () => {
  assert.deepEqual(
    splitSlashFocus('carry out / implement the plan'),
    ['carry out the plan', 'implement the plan'],
  );
});

test('无斜杠原样返回', () => {
  assert.deepEqual(splitSlashFocus('take measures'), ['take measures']);
});

test('shareTail 识别短语动词', () => {
  assert.equal(shareTail('roll out policies'), 'policies');
  assert.equal(shareTail('advance the green economy'), 'the green economy');
  assert.equal(shareTail('improve the service system'), 'the service system');
});