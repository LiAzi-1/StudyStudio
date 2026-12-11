'use strict';
/**
 * 移动端长效设备令牌（免重复扫码）。
 *
 * - 只在磁盘保存 token 的 sha256，不落明文
 * - 默认 180 天；关闭互通、重启应用都不清空
 * - 设置页可主动「撤销已配对设备」
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_TTL_MS = 180 * 24 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function createDeviceStore({ filePath = '', ttlMs = DEFAULT_TTL_MS, now = () => Date.now(), log = () => {} } = {}) {
  let devices = [];

  function load() {
    if (!filePath) return;
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      devices = Array.isArray(data.devices) ? data.devices : [];
    } catch {
      devices = [];
    }
  }

  function save() {
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, devices }, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (error) {
      log(`[Interop] 设备令牌保存失败：${error.message}`);
    }
  }

  function issue(name = '移动设备') {
    const token = crypto.randomBytes(24).toString('base64url');
    const hash = hashToken(token);
    const createdAt = new Date(now()).toISOString();
    const expiresAt = new Date(now() + ttlMs).toISOString();
    devices.push({ hash, name: String(name).slice(0, 60), createdAt, lastSeenAt: createdAt, expiresAt });
    save();
    return { token, expiresAt, name };
  }

  function verify(token) {
    const hash = hashToken(token);
    const device = devices.find((item) => item.hash === hash);
    if (!device) return false;
    if (Date.parse(device.expiresAt) <= now()) {
      devices = devices.filter((item) => item !== device);
      save();
      return false;
    }
    const last = Date.parse(device.lastSeenAt) || 0;
    if (now() - last > TOUCH_INTERVAL_MS) {
      device.lastSeenAt = new Date(now()).toISOString();
      save();
    }
    return true;
  }

  function revokeAll() {
    const count = devices.length;
    devices = [];
    save();
    return { revoked: count };
  }

  function list() {
    return devices.map(({ hash, ...rest }) => ({ id: hash.slice(0, 12), ...rest }));
  }

  load();
  return { issue, verify, revokeAll, list };
}

module.exports = { DEFAULT_TTL_MS, hashToken, createDeviceStore };