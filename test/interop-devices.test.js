'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createDeviceStore, DEFAULT_TTL_MS } = require('../src/main/interop/devices.js');

test('device store: 签发、校验、持久化、过期与撤销', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interop-devices-'));
  const file = path.join(dir, 'devices.json');
  let clock = Date.parse('2026-12-07T00:00:00.000Z');

  const store = createDeviceStore({ filePath: file, now: () => clock });
  const issued = store.issue('平板');
  assert.ok(issued.token.length > 20);
  assert.strictEqual(store.verify(issued.token), true);
  assert.strictEqual(store.verify('wrong-token'), false);

  // 重新加载磁盘后仍有效（关闭互通 / 重启应用）
  const reloaded = createDeviceStore({ filePath: file, now: () => clock });
  assert.strictEqual(reloaded.verify(issued.token), true);
  assert.strictEqual(reloaded.list().length, 1);
  assert.strictEqual(reloaded.list()[0].hash, undefined);

  // 过期失效
  clock += DEFAULT_TTL_MS + 1;
  const expired = createDeviceStore({ filePath: file, now: () => clock });
  assert.strictEqual(expired.verify(issued.token), false);

  const second = expired.issue('手机');
  assert.strictEqual(expired.verify(second.token), true);
  expired.revokeAll();
  assert.strictEqual(expired.verify(second.token), false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('device store: 无文件路径时纯内存可用', () => {
  const store = createDeviceStore({ filePath: '' });
  const issued = store.issue('临时');
  assert.strictEqual(store.verify(issued.token), true);
  store.revokeAll();
  assert.strictEqual(store.verify(issued.token), false);
});