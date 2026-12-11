'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');

const version = require('../src/main/plugins/distribution/version.js');
const repositories = require('../src/main/plugins/distribution/repositories.js');
const metadata = require('../src/main/plugins/distribution/metadata.js');
const installer = require('../src/main/plugins/distribution/installer.js');

const PACKAGE_MANIFEST = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'plugin-packages', 'circuit-diagram', 'plugin.json'),
  'utf8',
));

function jsonResponse(value) {
  return { ok: true, status: 200, json: async () => value };
}

function textResponse(value) {
  return { ok: true, status: 200, text: async () => value };
}

function bufferResponse(value) {
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
  };
}

function buildZip(manifest) {
  const zip = new AdmZip();
  zip.addFile('plugin.json', Buffer.from(JSON.stringify(manifest), 'utf8'));
  return zip.toBuffer();
}

function makeDistribution({ manifest, zip, onRequest }) {
  const release = {
    tag_name: 'v1.0.0',
    assets: [
      { name: 'plugin.json', browser_download_url: 'https://example.test/plugin.json' },
      { name: 'plugin.zip', browser_download_url: 'https://example.test/plugin.zip' },
    ],
  };
  return async (url) => {
    if (onRequest) onRequest(url);
    if (url.endsWith('/releases/latest')) return jsonResponse(release);
    if (url.endsWith('plugin.json')) return textResponse(JSON.stringify(manifest));
    if (url.endsWith('plugin.zip')) return bufferResponse(zip);
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-plugin-dist-'));
  test.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return root;
}

test('版本比较与白名单仓库', () => {
  assert.equal(version.compareVersions('0.8.0', '0.7.6'), 1);
  assert.equal(version.compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(version.compareVersions('0.7.9', '0.8.0'), -1);
  assert.equal(repositories.KNOWN_REPOSITORIES.length, 4);
  assert.equal(repositories.isAllowedRepository('https://github.com/LiAzi-1/studystudio-plugin-circuit-diagram'), true);
  assert.equal(repositories.isAllowedRepository('https://github.com/LiAzi-1/studystudio-plugin-automation-diagram'), true);
  assert.equal(repositories.isAllowedRepository('https://github.com/LiAzi-1/studystudio-plugin-math-diagram'), true);
  assert.equal(repositories.isAllowedRepository('https://github.com/evil/plugin'), false);
  assert.equal(repositories.isAllowedPublisher('LiAzi-1'), true);
  assert.equal(repositories.isAllowedPublisher('evil'), false);
});

test('检查更新识别可更新版本并写缓存', async () => {
  const cacheDir = tempRoot();
  const zip = buildZip(PACKAGE_MANIFEST);
  const manifest = { ...PACKAGE_MANIFEST, checksum: { ...PACKAGE_MANIFEST.checksum, value: installer.sha256(zip) } };
  const result = await metadata.checkUpdates({
    ids: ['circuit-diagram'],
    fetchImpl: makeDistribution({ manifest, zip }),
    getInstalled: () => ({ version: '0.9.0' }),
    appVersion: '0.8.0',
    cacheDir,
  });
  assert.equal(result.success, true);
  assert.equal(result.offline, false);
  assert.equal(result.results[0].state, 'update_available');
  assert.equal(result.results[0].remoteVersion, '1.0.0');
  assert.equal(fs.existsSync(path.join(cacheDir, 'circuit-diagram.json')), true);
});

test('检查更新离线时降级为 offline', async () => {
  const result = await metadata.checkUpdates({
    ids: ['circuit-diagram'],
    fetchImpl: async () => { throw new Error('network down'); },
    getInstalled: () => null,
  });
  assert.equal(result.results[0].state, 'offline');
  assert.equal(result.offline, true);
});

test('安装器校验 SHA-256 后原子写入清单并保留 data', async () => {
  const root = tempRoot();
  const pluginRoot = path.join(root, 'plugins');
  const pluginDir = path.join(pluginRoot, 'circuit-diagram');
  fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'data', 'custom.db'), 'keep', 'utf8');

  const zip = buildZip(PACKAGE_MANIFEST);
  const manifest = { ...PACKAGE_MANIFEST, checksum: { ...PACKAGE_MANIFEST.checksum, value: installer.sha256(zip) } };
  const patches = [];
  const result = await installer.installPlugin({
    id: 'circuit-diagram',
    confirm: true,
    repository: PACKAGE_MANIFEST.repository,
    pluginRoot,
    appVersion: '0.8.0',
    fetchImpl: makeDistribution({ manifest, zip }),
    getInstalled: () => ({ version: '0.9.0', enabled: true, dataSchemaVersion: 1 }),
    saveRegistry: (id, patch) => patches.push({ id, patch }),
  });
  assert.equal(result.success, true, result.error);
  assert.equal(result.previousVersion, '0.9.0');
  assert.equal(result.installedVersion, '1.0.0');
  const installed = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
  assert.equal(installed.version, '1.0.0');
  assert.equal(fs.readFileSync(path.join(pluginDir, 'data', 'custom.db'), 'utf8'), 'keep');
  assert.equal(patches[0].patch.origin, 'user');
  assert.equal(patches[0].patch.enabled, true);
});

test('校验和不匹配时拒绝安装', async () => {
  const root = tempRoot();
  const zip = buildZip(PACKAGE_MANIFEST);
  const manifest = { ...PACKAGE_MANIFEST, checksum: { ...PACKAGE_MANIFEST.checksum, value: 'a'.repeat(64) } };
  const result = await installer.installPlugin({
    id: 'circuit-diagram',
    confirm: true,
    repository: PACKAGE_MANIFEST.repository,
    pluginRoot: path.join(root, 'plugins'),
    appVersion: '0.8.0',
    fetchImpl: makeDistribution({ manifest, zip }),
  });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_CHECKSUM_MISMATCH');
});

test('安装未确认时拒绝', async () => {
  const result = await installer.installPlugin({
    id: 'circuit-diagram',
    confirm: false,
    repository: PACKAGE_MANIFEST.repository,
    pluginRoot: tempRoot(),
  });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_CONFIRM_REQUIRED');
});

test('minAppVersion 高于当前应用时拒绝安装', async () => {
  const root = tempRoot();
  const zip = buildZip(PACKAGE_MANIFEST);
  const manifest = {
    ...PACKAGE_MANIFEST,
    minAppVersion: '0.9.0',
    checksum: { ...PACKAGE_MANIFEST.checksum, value: installer.sha256(zip) },
  };
  const result = await installer.installPlugin({
    id: 'circuit-diagram',
    confirm: true,
    repository: PACKAGE_MANIFEST.repository,
    pluginRoot: path.join(root, 'plugins'),
    appVersion: '0.7.6',
    fetchImpl: makeDistribution({ manifest, zip }),
  });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_MIN_APP_VERSION');
});