'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { applyToRoot } = require('../scripts/apply-plugin-mobile.js');

function writePlugin(root, dir, value) {
  const target = path.join(root, dir);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'plugin.json'), JSON.stringify(value, null, 2), 'utf8');
}

test('plugin mobile apply: 干跑不写、只认 -diagram 目录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-mobile-'));
  writePlugin(root, 'math-diagram', { schemaVersion: 2, id: 'math-diagram', name: '数学图示', version: '1.0.0' });
  writePlugin(root, 'english-learning', { schemaVersion: 2, id: 'english-learning', name: '英语', version: '1.0.0' });

  const result = applyToRoot({ root, dryRun: true });
  assert.strictEqual(result.changed.length, 1);
  assert.strictEqual(result.changed[0].id, 'math-diagram');

  const raw = JSON.parse(fs.readFileSync(path.join(root, 'math-diagram', 'plugin.json'), 'utf8'));
  assert.strictEqual(raw.mobile, undefined);

  fs.rmSync(root, { recursive: true, force: true });
});

test('plugin mobile apply: 写入 mobile、备份、幂等、坏 JSON 只跳过', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-mobile-'));
  writePlugin(root, 'math-diagram', { schemaVersion: 2, id: 'math-diagram', name: '数学图示', version: '1.0.0' });
  writePlugin(root, 'circuit-diagram', {
    schemaVersion: 2, id: 'circuit-diagram', name: '电路图', mobile: { view: 'form' },
  });
  const badDir = path.join(root, 'bad-diagram');
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(path.join(badDir, 'plugin.json'), '{ not json', 'utf8');

  const first = applyToRoot({ root, dryRun: false });
  assert.strictEqual(first.changed.length, 1);
  assert.strictEqual(first.skipped.length, 1);
  assert.strictEqual(first.failed.length, 1);

  const plugin = JSON.parse(fs.readFileSync(path.join(root, 'math-diagram', 'plugin.json'), 'utf8'));
  assert.strictEqual(plugin.mobile.view, 'form');
  assert.strictEqual(plugin.mobile.form.fields[0].name, 'text');
  assert.strictEqual(plugin.mobile.form.submit.steps[0].builtin, 'extract');
  assert.strictEqual(plugin.mobile.form.submit.steps[1].input.ir, '$previous.ir');
  assert.strictEqual(plugin.mobile.label, '数学图示');
  assert.deepStrictEqual(plugin.version, '1.0.0');

  const backups = fs.readdirSync(path.join(root, 'math-diagram')).filter((name) => name.startsWith('plugin.json.bak-'));
  assert.strictEqual(backups.length, 1);

  const second = applyToRoot({ root, dryRun: false });
  assert.strictEqual(second.changed.length, 0);
  assert.strictEqual(second.skipped.length, 2);

  fs.rmSync(root, { recursive: true, force: true });
});