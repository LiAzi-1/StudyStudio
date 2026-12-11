'use strict';
const test = require('node:test');
const assert = require('node:assert');
const enrich = require('../src/main/english/paper/enrich.js');

test('音标校验：串词的美音会被丢掉（judgement 的 us 返回成 spark）', () => {
  const fixed = enrich.sanitizePhoneticPair({ uk: '/ˈdʒʌdʒmənt/', us: '/spɑːk/' });
  assert.equal(fixed.uk, '/ˈdʒʌdʒmənt/');
  assert.equal(fixed.us, '', '完全不像同一个词的美音应丢弃');
});

test('音标校验：正常的英美音差异要保留', () => {
  const kept = enrich.sanitizePhoneticPair({ uk: '/ˈsaʊnd.træk/', us: '/ˈsɑʊnd·træk/' });
  assert.equal(kept.us, '/ˈsɑʊnd·træk/');

  const schedule = enrich.sanitizePhoneticPair({ uk: '/ˈʃedjuːl/', us: '/ˈskedʒuːl/' });
  assert.equal(schedule.us, '/ˈskedʒuːl/', '有共同音节的差异属于正常英美音');

  const tomato = enrich.sanitizePhoneticPair({ uk: '/təˈmɑːtəʊ/', us: '/təˈmeɪtoʊ/' });
  assert.equal(tomato.us, '/təˈmeɪtoʊ/');
});

test('音标校验：只有一个或为空时原样返回', () => {
  assert.deepEqual(enrich.sanitizePhoneticPair({ uk: '/θiːf/', us: '' }), { uk: '/θiːf/', us: '' });
  assert.deepEqual(enrich.sanitizePhoneticPair({}), { uk: '', us: '' });
  assert.deepEqual(enrich.sanitizePhoneticPair(null), { uk: '', us: '' });
});
