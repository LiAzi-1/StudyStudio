'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  createSyncService,
  sanitizeText,
  sanitizeValue,
  sha256,
  SYNC_TABLES,
  HARD_EXCLUDED,
} = require('../src/main/storage/sync.js');

const Database = require('better-sqlite3');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-sync-'));
const syncRoot = path.join(base, 'sync-root');
fs.mkdirSync(syncRoot, { recursive: true });

const db = new Database(path.join(base, 'main.db'));
db.exec(`
  CREATE TABLE subjects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT);
  CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT, content TEXT, updated_at TEXT);
  CREATE TABLE ai_chat_sessions (id TEXT PRIMARY KEY, title TEXT, context_json TEXT);
  CREATE TABLE ai_chat_messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT);
  CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
`);

const prefs = new Map();
const fakeDatabase = {
  getDatabase: () => db,
  getAppPreference: (key) => (prefs.has(key) ? { key, value: prefs.get(key) } : null),
  setAppPreference: (key, value) => {
    prefs.set(key, String(value ?? ''));
    return { success: true, key, value: String(value ?? '') };
  },
};

const storage = {
  getSyncRoot: () => syncRoot,
  getPluginRoot: () => path.join(base, 'plugins'),
  ensureDeviceId: () => 'device-a',
  validateRoot: () => ({ state: 'ready', message: '目录可用' }),
};

const service = createSyncService({ database: fakeDatabase, storage });

test.after(() => {
  try { db.close(); } catch { /* 忽略 */ }
  try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ }
});

function writeOtherSnapshot(deviceId, tables) {
  const dir = path.join(syncRoot, 'devices', deviceId);
  fs.mkdirSync(dir, { recursive: true });
  const json = JSON.stringify({
    schemaVersion: 1,
    deviceId,
    exportedAt: new Date().toISOString(),
    tables,
  });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), json, 'utf8');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    schemaVersion: 1,
    deviceId,
    size: Buffer.byteLength(json, 'utf8'),
    sha256: sha256(json),
    counts: Object.fromEntries(Object.entries(tables).map(([key, value]) => [key, value.length])),
  }), 'utf8');
}

test('同步白名单不包含密钥、导入暂存与缓存表', () => {
  const names = SYNC_TABLES.map((item) => item.table);
  assert.ok(!names.includes('app_settings'));
  assert.ok(!names.includes('import_staging'));
  assert.ok(!names.includes('question_analysis_cache'));
  HARD_EXCLUDED.forEach((name) => assert.ok(!names.includes(name)));
  assert.ok(names.includes('notes'));
  assert.ok(names.includes('translation_cards'));
});

test('疑似密钥在文本与结构化数据中都会被脱敏', () => {
  assert.equal(sanitizeText('key sk-live-abcdef123456 ok'), 'key sk-*** ok');
  const clean = sanitizeValue({
    apiKey: 'sk-live-abcdef123456',
    token: 'abc',
    nested: { secret: 'x', content: '请用 sk-test-12345678' },
    url: 'https://x.test/a?api_key=abcdef&b=1',
  });
  assert.equal('apiKey' in clean, false);
  assert.equal('token' in clean, false);
  assert.equal('secret' in clean.nested, false);
  assert.match(clean.nested.content, /sk-\*\*\*/);
  assert.match(clean.url, /api_key=\*\*\*/);
});

test('导出快照：仅白名单表、含清单摘要、无密钥', () => {
  db.prepare('INSERT INTO subjects (id, name) VALUES (?, ?)').run('s1', '数学');
  db.prepare('INSERT INTO notes (id, title, content) VALUES (?, ?, ?)').run('n1', '笔记', '内容');
  db.prepare('INSERT INTO ai_chat_sessions (id, title) VALUES (?, ?)').run('c1', '会话');
  db.prepare('INSERT INTO ai_chat_messages (id, session_id, role, content) VALUES (?, ?, ?, ?)')
    .run('m1', 'c1', 'user', '我的 key 是 sk-live-abcdef123456');
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('ai_settings', '{"apiKey":"sk-live-abcdef123456"}');

  const result = service.exportSnapshot();
  assert.equal(result.success, true, result.error);
  const file = path.join(syncRoot, 'devices', 'device-a', 'snapshot.json');
  assert.equal(fs.existsSync(file), true);
  const json = fs.readFileSync(file, 'utf8');
  assert.ok(!json.includes('"app_settings"'));
  assert.ok(!json.includes('sk-live-abcdef123456'));
  const payload = JSON.parse(json);
  assert.equal(payload.tables.subjects.length, 1);
  assert.equal(payload.tables.notes.length, 1);
  assert.ok(payload.tables.ai_chat_messages[0].content.includes('sk-***'));

  const manifest = JSON.parse(fs.readFileSync(path.join(syncRoot, 'devices', 'device-a', 'manifest.json'), 'utf8'));
  assert.equal(manifest.sha256, sha256(json));
  assert.equal(manifest.counts.notes, 1);
});

test('关闭 AI 会话同步后导出不含会话对象', () => {
  service.setSessionSync({ enabled: false });
  const result = service.exportSnapshot();
  assert.equal(result.success, true);
  const payload = JSON.parse(fs.readFileSync(path.join(syncRoot, 'devices', 'device-a', 'snapshot.json'), 'utf8'));
  assert.equal('ai_chat_sessions' in payload.tables, false);
  assert.equal('ai_chat_messages' in payload.tables, false);
  service.setSessionSync({ enabled: true });
});

test('导入对端快照：新对象插入，同主键不同内容生成冲突副本', () => {
  writeOtherSnapshot('device-b', {
    subjects: [{ id: 's1', name: '数学（对端改名）' }, { id: 's2', name: '英语' }],
    notes: [{ id: 'n2', title: '对端笔记', content: '来自 B' }],
  });
  const result = service.importSnapshots();
  assert.equal(result.success, true, result.error);
  assert.equal(result.imported.subjects, 1);
  assert.equal(result.imported.notes, 1);
  assert.ok(result.conflicts.some((item) => item.table === 'subjects' && item.pk === 's1'));
  const conflictDir = path.join(syncRoot, 'conflicts', 'subjects');
  const files = fs.readdirSync(conflictDir);
  assert.ok(files.some((name) => name.startsWith('s1.device-b.')));
  const local = db.prepare('SELECT name FROM subjects WHERE id = ?').get('s1');
  assert.equal(local.name, '数学');
});

test('status 统计未决冲突数量并回显最近同步时间', () => {
  const status = service.status();
  assert.equal(status.enabled, true);
  assert.ok(status.pendingConflicts >= 1);
  assert.equal(status.sessionSyncEnabled, true);
  assert.ok(status.lastSyncAt);
});

test('快照摘要不匹配时拒绝导入该设备', () => {
  writeOtherSnapshot('device-c', { subjects: [{ id: 's3', name: '物理' }] });
  const file = path.join(syncRoot, 'devices', 'device-c', 'snapshot.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('物理', '化学'), 'utf8');
  const result = service.importSnapshots();
  assert.equal(result.success, true);
  assert.equal(result.imported.subjects || 0, 0);
  assert.ok(result.failures.some((item) => item.deviceId === 'device-c'));
});