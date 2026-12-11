'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const guard = require('../src/main/storage/pathGuard.js');

const isWindows = process.platform === 'win32';
const D = (tail = '') => (isWindows ? path.join('D:\\StudyStudioPlugins', tail) : path.join('/tmp/StudyStudioPlugins', tail));
const C = (tail = '') => (isWindows ? path.join('C:\\Users\\A', tail) : path.join('/tmp/users/A', tail));

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-pathguard-'));
  test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return dir;
}

test('normalizePath 统一盘符大小写并折叠 . 与 ..', { skip: !isWindows }, () => {
  const upper = guard.normalizePath('d:\\study\\..\\study');
  assert.equal(upper.ok, true);
  assert.equal(upper.path, 'D:\\study');
});

test('normalizePath 保留 UNC 前缀并折叠相对段', { skip: !isWindows }, () => {
  const result = guard.normalizePath('\\\\nas\\share\\a\\..\\b');
  assert.equal(result.ok, true);
  assert.equal(result.path, '\\\\nas\\share\\b');
});

test('normalizePath 保留路径中的空格', { skip: !isWindows }, () => {
  const result = guard.normalizePath(path.join('D:\\Study Studio', 'plugins'));
  assert.equal(result.ok, true);
  assert.ok(result.path.includes('Study Studio'));
});

test('normalizePath 幂等', () => {
  const dir = makeTempDir();
  const first = guard.normalizePath(dir);
  const second = guard.normalizePath(guard.normalizePath(dir).path);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.path, second.path);
});

test('normalizePath 空串返回 E_PATH_INVALID', () => {
  const result = guard.normalizePath('   ');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_PATH_INVALID');
});

test('normalizePath 非字符串返回 E_PATH_INVALID', () => {
  assert.equal(guard.normalizePath(null).code, 'E_PATH_INVALID');
  assert.equal(guard.normalizePath(42).code, 'E_PATH_INVALID');
  assert.equal(guard.normalizePath({}).code, 'E_PATH_INVALID');
});

test('isInside 判定子目录并拒绝同名前缀目录', () => {
  assert.equal(guard.isInside(D(), D('x')), true);
  assert.equal(guard.isInside(D(), `${D()}X`), false);
  assert.equal(guard.isInside(D(), D()), false);
});

test('isInside 大小写不敏感', { skip: !isWindows }, () => {
  assert.equal(guard.isInside('d:\\StudyStudioPlugins', 'D:\\STUDYSTUDIOPLUGINS\\x'), true);
});

test('isInside 跨盘返回 false', () => {
  assert.equal(guard.isInside(C('x'), D('y')), false);
});

test('isInside 拒绝 .. 逃逸', () => {
  assert.equal(guard.isInside(D(), path.join(D(), '..', 'outside')), false);
});

test('isOverlapping 识别祖先关系与自身', () => {
  assert.equal(guard.isOverlapping(D(), D('x')), true);
  assert.equal(guard.isOverlapping(D('x'), D()), true);
  assert.equal(guard.isOverlapping(D(), D()), true);
  assert.equal(guard.isOverlapping(D('a'), D('b')), false);
});

test('isOverlapping 盘符根与任意同盘目录重叠', { skip: !isWindows }, () => {
  assert.equal(guard.isOverlapping('D:\\', D()), true);
  assert.equal(guard.isOverlapping(C('x'), 'D:\\'), false);
});

test('probeWritable 对可写目录返回 ok 且不留残留文件', () => {
  const dir = makeTempDir();
  const result = guard.probeWritable(dir);
  assert.equal(result.ok, true);
  const leftovers = fs.readdirSync(dir).filter((name) => name.startsWith('.ss-write-probe-'));
  assert.deepEqual(leftovers, []);
});

test('probeWritable 对不存在的目录返回 E_NOT_WRITABLE', () => {
  const dir = path.join(os.tmpdir(), `ss-missing-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const result = guard.probeWritable(dir);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_NOT_WRITABLE');
});

test('probeWritable 对文件返回 E_NOT_WRITABLE', () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'plain.txt');
  fs.writeFileSync(file, 'x');
  const result = guard.probeWritable(file);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_NOT_WRITABLE');
});

test('probeFreeBytes 对真实目录返回数字或 null，不抛异常', () => {
  const dir = makeTempDir();
  const result = guard.probeFreeBytes(dir);
  assert.ok(result === null || (typeof result.freeBytes === 'number' && result.freeBytes >= 0));
});

test('nearestExistingParent 向上找到已存在目录', () => {
  const dir = makeTempDir();
  const deep = path.join(dir, 'a', 'b', 'c');
  assert.equal(guard.nearestExistingParent(deep), dir);
});

test('forbidReason 拒绝 Windows 系统目录', { skip: !isWindows }, () => {
  const result = guard.forbidReason({ kind: 'plugin', path: 'C:\\Windows\\System32' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_FORBIDDEN_PATH');
});

test('forbidReason 拒绝 Program Files', { skip: !isWindows }, () => {
  const result = guard.forbidReason({ kind: 'sync', path: 'C:\\Program Files\\SomeApp' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_FORBIDDEN_PATH');
});

test('forbidReason 拒绝盘符根', { skip: !isWindows }, () => {
  const result = guard.forbidReason({ kind: 'plugin', path: 'D:\\' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_FORBIDDEN_PATH');
});

test('forbidReason 插件目录拒绝 UNC，同步根允许 UNC', { skip: !isWindows }, () => {
  const plugin = guard.forbidReason({ kind: 'plugin', path: '\\\\nas\\share\\plugins' });
  assert.equal(plugin.ok, false);
  assert.equal(plugin.code, 'E_FORBIDDEN_PATH');
  const sync = guard.forbidReason({ kind: 'sync', path: '\\\\nas\\share\\sync' });
  assert.equal(sync.ok, true);
});

test('forbidReason 拒绝插件目录与学习数据根重叠', () => {
  const studyRoot = path.join(makeTempDir(), 'studystudio');
  const inside = path.join(studyRoot, 'plugins');
  const result = guard.forbidReason({ kind: 'plugin', path: inside, userDataRoot: studyRoot });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_FORBIDDEN_PATH');
});

test('forbidReason 接受普通独立目录', () => {
  const pluginRoot = D();
  const result = guard.forbidReason({ kind: 'plugin', path: pluginRoot, userDataRoot: C('study') });
  if (isWindows && /^C:/.test(pluginRoot)) {
    assert.equal(result.ok, false);
  } else {
    assert.equal(result.ok, true);
  }
});

test('forbidReason 拒绝安装目录及其子目录', { skip: !isWindows }, () => {
  const installDir = 'D:\\Apps\\StudyStudio';
  assert.equal(guard.forbidReason({ kind: 'sync', path: installDir, installDir }).ok, false);
  assert.equal(guard.forbidReason({ kind: 'sync', path: path.join(installDir, 'data'), installDir }).ok, false);
});