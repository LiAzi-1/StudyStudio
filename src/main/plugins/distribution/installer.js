'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { validateManifest } = require('../manifest.js');
const { compareVersions } = require('./version.js');
const { request, resolveRelease, fetchRemoteManifest } = require('./metadata.js');

const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const MANIFEST_FILE = 'plugin.json';

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function safeEntry(name) {
  const normalized = String(name || '').replace(/\\/g, '/');
  return normalized && !normalized.startsWith('/') && !normalized.split('/').includes('..');
}

async function installPlugin({
  id,
  confirm = false,
  fetchImpl = global.fetch,
  repository = '',
  pluginRoot = '',
  appVersion = '',
  getInstalled = () => null,
  saveRegistry = () => {},
  backupDir = '',
} = {}) {
  if (confirm !== true) {
    return { success: false, code: 'E_CONFIRM_REQUIRED', error: '安装插件需要显式确认', id };
  }
  if (!pluginRoot) return { success: false, code: 'E_ROOT_UNAVAILABLE', error: '插件目录不可用', id };
  const local = getInstalled(id);
  const previousVersion = String(local?.version || '');

  let resolved = null;
  let remote = null;
  try {
    resolved = await resolveRelease({ id, repository, fetchImpl, channel: 'release' });
    remote = await fetchRemoteManifest({ resolved, fetchImpl });
  } catch (error) {
    return { success: false, code: error.code || 'E_OFFLINE', error: error.message, id, previousVersion };
  }
  if (!remote.ok) {
    return { success: false, code: remote.code || 'E_MANIFEST_INVALID', error: remote.error, id, previousVersion };
  }
  const manifest = remote.manifest;
  const minAppVersion = String(manifest.minAppVersion || '');
  if (minAppVersion && appVersion && compareVersions(minAppVersion, appVersion) > 0) {
    return {
      success: false,
      code: 'E_MIN_APP_VERSION',
      error: `需要应用 ${minAppVersion} 或更高版本（当前 ${appVersion}）`,
      id,
      previousVersion,
    };
  }
  if (local && Number(manifest.dataSchemaVersion) > Number(local.dataSchemaVersion || 1)) {
    return {
      success: false,
      code: 'E_DATA_SCHEMA_UNSUPPORTED',
      error: '插件数据需要迁移，请使用支持该版本的应用程序或联系发布者',
      id,
      previousVersion,
    };
  }

  const assetName = String(manifest.updateSource?.assetName || 'plugin.zip');
  const zipAsset = (remote.assets || []).find((asset) => asset.name === assetName);
  if (!zipAsset?.browser_download_url) {
    return { success: false, code: 'E_PACKAGE_INVALID', error: `发布包缺少 ${assetName}`, id, previousVersion };
  }
  let buffer = null;
  try {
    buffer = await request(zipAsset.browser_download_url, fetchImpl, 'buffer');
  } catch (error) {
    return { success: false, code: 'E_OFFLINE', error: error.message, id, previousVersion };
  }
  if (buffer.length > MAX_PACKAGE_BYTES) {
    return { success: false, code: 'E_DOWNLOAD_TOO_LARGE', error: '发布包超过 50MB 限制', id, previousVersion };
  }
  const expected = String(manifest.checksum?.value || '');
  if (!expected || sha256(buffer) !== expected) {
    return { success: false, code: 'E_CHECKSUM_MISMATCH', error: '校验和不匹配，已拒绝安装', id, previousVersion };
  }

  const stagingBase = path.join(pluginRoot, '.studystudio', 'staging');
  const staging = path.join(stagingBase, `install-${Date.now()}-${id}`);
  let installedVersion = '';
  try {
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();
    if (entries.some((entry) => !safeEntry(entry.entryName))) {
      return { success: false, code: 'E_PACKAGE_INVALID', error: '发布包包含非法路径', id, previousVersion };
    }
    fs.mkdirSync(staging, { recursive: true });
    zip.extractAllTo(staging, true);
    const manifestPath = path.join(staging, String(manifest.updateSource?.manifestAssetName || MANIFEST_FILE));
    const checked = validateManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '')), { dirName: id });
    if (!checked.ok) {
      return { success: false, code: 'E_PACKAGE_INVALID', error: checked.errors.join('；'), id, previousVersion };
    }
    if (checked.plugin.id !== id) {
      return { success: false, code: 'E_VERSION_MISMATCH', error: '包内清单 id 与请求不一致', id, previousVersion };
    }
    installedVersion = String(checked.plugin.version || '');

    const target = path.join(pluginRoot, id);
    fs.mkdirSync(target, { recursive: true });
    fs.mkdirSync(path.join(target, 'data'), { recursive: true });
    if (backupDir && fs.existsSync(path.join(target, MANIFEST_FILE))) {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.copyFileSync(path.join(target, MANIFEST_FILE), path.join(backupDir, `${Date.now()}-${MANIFEST_FILE}`));
    }
    const temp = path.join(target, `${MANIFEST_FILE}.tmp`);
    fs.copyFileSync(manifestPath, temp);
    fs.renameSync(temp, path.join(target, MANIFEST_FILE));

    saveRegistry(id, {
      origin: 'user',
      installedVersion,
      enabled: local ? Boolean(local.enabled) : false,
      importedAt: local?.importedAt || new Date().toISOString(),
      deletedAt: null,
      updatedAt: new Date().toISOString(),
    });
    return {
      success: true,
      id,
      previousVersion,
      installedVersion,
      backupManifest: backupDir || null,
      stagingCleaned: true,
    };
  } catch (error) {
    return {
      success: false,
      code: error.code || 'E_PACKAGE_INVALID',
      error: `安装失败：${error.message}`,
      id,
      previousVersion,
    };
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}

module.exports = {
  MAX_PACKAGE_BYTES,
  sha256,
  safeEntry,
  installPlugin,
};