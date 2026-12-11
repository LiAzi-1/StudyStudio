'use strict';

const fs = require('fs');
const path = require('path');
const { validateManifest } = require('../manifest.js');
const { compareVersions } = require('./version.js');
const { repositoryForPlugin, isAllowedRepository, isAllowedPublisher } = require('./repositories.js');

const TIMEOUT_MS = 30000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function githubApi(repository) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(String(repository || '').trim());
  if (!match) return '';
  return `https://api.github.com/repos/${match[1]}/${match[2]}`;
}

async function request(url, fetchImpl, as = 'json') {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
  try {
    const response = await fetchImpl(url, {
      signal: controller?.signal,
      headers: { 'User-Agent': 'StudyStudio', Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (as === 'buffer') return Buffer.from(await response.arrayBuffer());
    if (as === 'text') return String(await response.text());
    return response.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function readCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeCache(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
  } catch {
    /* 缓存失败不影响在线检查 */
  }
}

async function resolveRelease({ id, repository, fetchImpl, channel = 'release' }) {
  const api = githubApi(repository);
  if (!api) throw Object.assign(new Error('仓库地址无效'), { code: 'E_SOURCE_NOT_ALLOWED' });
  const release = channel === 'prerelease'
    ? (await request(`${api}/releases`, fetchImpl, 'json'))?.[0]
    : await request(`${api}/releases/latest`, fetchImpl, 'json');
  if (!release) throw Object.assign(new Error('未找到发布版本'), { code: 'E_OFFLINE' });
  const assets = Array.isArray(release.assets) ? release.assets : [];
  return { id, repository, release, assets };
}

async function fetchRemoteManifest({ resolved, fetchImpl, manifestAssetName = 'plugin.json' }) {
  const asset = resolved.assets.find((item) => item.name === manifestAssetName);
  if (!asset?.browser_download_url) {
    return { ok: false, error: '发布包缺少 plugin.json', code: 'E_SOURCE_NOT_ALLOWED' };
  }
  const text = await request(asset.browser_download_url, fetchImpl, 'text');
  let raw = null;
  try {
    raw = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, error: '远程清单 JSON 解析失败', code: 'E_MANIFEST_INVALID' };
  }
  const checked = validateManifest(raw, { dirName: resolved.id });
  if (!checked.ok) {
    return { ok: false, error: checked.errors.join('；'), code: 'E_MANIFEST_INVALID', raw };
  }
  if (checked.plugin.id !== resolved.id) {
    return { ok: false, error: '远程清单 id 与请求不一致', code: 'E_VERSION_MISMATCH', raw };
  }
  if (!isAllowedRepository(checked.plugin.repository) || !isAllowedPublisher(checked.plugin.updateSource?.publisher)) {
    return { ok: false, error: '来源不在白名单内', code: 'E_SOURCE_NOT_ALLOWED', raw };
  }
  return { ok: true, manifest: checked.plugin, raw, assets: resolved.assets, release: resolved.release };
}

async function checkUpdates({
  ids = [],
  force = false,
  fetchImpl = global.fetch,
  getInstalled = () => null,
  appVersion = '',
  cacheDir = '',
  now = () => Date.now(),
} = {}) {
  const targetIds = ids.length ? ids : ['circuit-diagram', 'electrical-machines-diagram', 'automation-diagram'];
  const results = [];
  let offline = false;
  for (const id of targetIds) {
    const repository = repositoryForPlugin(id);
    const local = getInstalled(id);
    const localVersion = String(local?.version || '');
    const cacheFile = cacheDir ? path.join(cacheDir, `${id}.json`) : '';
    if (cacheFile && !force) {
      const cached = readCache(cacheFile);
      if (cached && now() - Number(cached.checkedAtMs || 0) < CACHE_TTL_MS) {
        results.push({ ...cached.result, localVersion });
        continue;
      }
    }
    try {
      if (!repository) throw Object.assign(new Error('未配置更新源'), { code: 'E_SOURCE_NOT_ALLOWED' });
      const resolved = await resolveRelease({ id, repository, fetchImpl, channel: 'release' });
      const remote = await fetchRemoteManifest({ resolved, fetchImpl });
      if (!remote.ok) {
        results.push({
          id,
          localVersion,
          remoteVersion: null,
          state: 'source_invalid',
          repository,
          minAppVersion: '',
          publisherAllowed: false,
          error: remote.error,
        });
        continue;
      }
      const remoteVersion = String(remote.manifest.version || '');
      const state = !localVersion
        ? 'not_installed'
        : compareVersions(remoteVersion, localVersion) > 0
          ? 'update_available'
          : compareVersions(remoteVersion, localVersion) < 0
            ? 'local_newer'
            : 'up_to_date';
      const result = {
        id,
        localVersion,
        remoteVersion,
        state,
        repository,
        minAppVersion: String(remote.manifest.minAppVersion || ''),
        publisherAllowed: true,
      };
      results.push(result);
      if (cacheFile) writeCache(cacheFile, { checkedAtMs: now(), result });
    } catch (error) {
      const isOffline = !error?.status || error?.status >= 500 || error?.name === 'AbortError';
      if (isOffline) offline = true;
      results.push({
        id,
        localVersion,
        remoteVersion: null,
        state: isOffline ? 'offline' : 'error',
        repository,
        minAppVersion: '',
        publisherAllowed: false,
        error: error?.message || '检查更新失败',
      });
    }
  }
  return { success: true, checkedAt: new Date(now()).toISOString(), offline, results };
}

module.exports = {
  TIMEOUT_MS,
  CACHE_TTL_MS,
  githubApi,
  request,
  resolveRelease,
  fetchRemoteManifest,
  checkUpdates,
};