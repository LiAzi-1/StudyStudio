'use strict';
/**
 * 存储路径安全判定。
 *
 * 只放纯路径 / 文件系统探测逻辑，不依赖 electron 与数据库：
 *   - 归一化：绝对路径、统一盘符大小写、折叠 . 与 ..、保留 UNC 前缀；
 *   - 归属判定：用 path.relative 而不是字符串前缀，避免 `D:\PluginsX` 被误判为 `D:\Plugins` 的子目录；
 *   - 可写 / 空间探测：失败只返回错误码，不向调用方抛异常；
 *   - 禁用路径：系统目录、安装目录、盘符根、UNC（插件目录）等。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CODES = Object.freeze({
  PATH_INVALID: 'E_PATH_INVALID',
  FORBIDDEN_PATH: 'E_FORBIDDEN_PATH',
  NOT_WRITABLE: 'E_NOT_WRITABLE',
  SPACE_LOW: 'E_SPACE_LOW',
  DRIVE_NOT_READY: 'E_DRIVE_NOT_READY',
});

const WINDOWS_SYSTEM_DIRS = Object.freeze([
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
]);

function invalid(message, code = CODES.PATH_INVALID) {
  return { ok: false, path: '', code, message, suggestion: '' };
}

function normalizePath(input) {
  if (typeof input !== 'string' || !input.trim()) {
    return invalid('路径不能为空');
  }
  let resolved;
  try {
    resolved = path.resolve(input.trim());
  } catch (error) {
    return invalid(`路径无法解析：${error.message}`);
  }
  // Windows 盘符统一大写，保证两次归一化结果一致
  if (/^[a-zA-Z]:/.test(resolved)) resolved = resolved[0].toUpperCase() + resolved.slice(1);
  const parsed = path.parse(resolved);
  if (resolved !== parsed.root) resolved = resolved.replace(/[\\/]+$/, '');
  if (!resolved) return invalid('路径无效');
  return { ok: true, path: resolved, code: '', message: '' };
}

function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return a.toLowerCase() === b.toLowerCase();
}

function isUnc(input) {
  return typeof input === 'string' && /^\\\\[^\\]+\\[^\\]+/.test(input);
}

/** target 是否严格位于 root 之内（不含 root 自身） */
function isInside(root, target) {
  const left = normalizePath(root);
  const right = normalizePath(target);
  if (!left.ok || !right.ok) return false;
  const rootA = path.parse(left.path).root;
  const rootB = path.parse(right.path).root;
  if (rootA.toLowerCase() !== rootB.toLowerCase()) return false;
  const rel = path.relative(left.path, right.path);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 任意一方是另一方祖先，或两者相同，即视为重叠 */
function isOverlapping(a, b) {
  const left = normalizePath(a);
  const right = normalizePath(b);
  if (!left.ok || !right.ok) return false;
  return samePath(left.path, right.path) || isInside(left.path, right.path) || isInside(right.path, left.path);
}

/** 目录本身可写：写一个随机探针文件后删除，失败映射为错误码而不是抛异常 */
function probeWritable(dir) {
  const normalized = normalizePath(dir);
  if (!normalized.ok) return { ok: false, code: normalized.code, message: normalized.message };
  let stat = null;
  try {
    stat = fs.statSync(normalized.path);
  } catch {
    return { ok: false, code: CODES.NOT_WRITABLE, message: '目录不存在或无法访问' };
  }
  if (!stat.isDirectory()) {
    return { ok: false, code: CODES.NOT_WRITABLE, message: '目标不是目录' };
  }
  const probe = path.join(normalized.path, `.ss-write-probe-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(probe, 'ok', { flag: 'wx' });
    fs.rmSync(probe, { force: true });
    return { ok: true, code: '', message: '' };
  } catch (error) {
    try { fs.rmSync(probe, { force: true }); } catch { /* 清理失败忽略 */ }
    if (error?.code === 'ENOSPC') {
      return { ok: false, code: CODES.SPACE_LOW, message: '磁盘空间不足' };
    }
    return {
      ok: false,
      code: CODES.NOT_WRITABLE,
      message: `目录不可写：${error?.message || error}。请换一个当前用户可写目录`,
    };
  }
}

/** 可用空间；fs.statfs 不可用时返回 null，不视为失败 */
function probeFreeBytes(dir) {
  const normalized = normalizePath(dir);
  if (!normalized.ok) return null;
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const stats = fs.statfsSync(normalized.path);
    const bsize = Number(stats.bsize);
    const bavail = Number(stats.bavail);
    if (!Number.isFinite(bsize) || !Number.isFinite(bavail)) return null;
    return {
      freeBytes: bsize * bavail,
      totalBytes: bsize * Number(stats.blocks || 0),
    };
  } catch {
    return null;
  }
}

function nearestExistingParent(input) {
  const normalized = normalizePath(input);
  if (!normalized.ok) return '';
  let current = normalized.path;
  const root = path.parse(current).root;
  for (let guard = 0; guard < 64; guard += 1) {
    if (fs.existsSync(current)) return current;
    if (samePath(current, root) || !current) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return '';
}

function forbidden(message, suggestion = '') {
  return { ok: false, code: CODES.FORBIDDEN_PATH, message, suggestion };
}

/**
 * 禁用路径判定。kind=plugin 拒绝 UNC；kind=sync 允许 UNC（由配置层做风险确认）。
 */
function forbidReason({ kind = 'plugin', path: input, userDataRoot = '', installDir = '' } = {}) {
  const normalized = normalizePath(input);
  if (!normalized.ok) return normalized;
  const target = normalized.path;
  const root = path.parse(target).root;

  if (samePath(target, root)) {
    return forbidden('不能直接使用磁盘根目录，请选择根目录下的专用文件夹', '例如 D:\\StudyStudio\\plugins');
  }

  if (kind === 'plugin' && isUnc(target)) {
    return forbidden('插件目录不支持网络共享路径（UNC）', '请改用本机磁盘目录；网络同步请配置「同步根」');
  }

  if (process.platform === 'win32') {
    for (const dir of WINDOWS_SYSTEM_DIRS) {
      if (samePath(target, dir) || isInside(dir, target)) {
        return forbidden('不能使用系统目录作为数据目录', '请选择用户自己的文件夹');
      }
    }
    if (installDir && (samePath(target, installDir) || isInside(installDir, target))) {
      return forbidden('不能使用应用安装目录作为数据目录', '请选择用户自己的文件夹');
    }
  }

  if (kind === 'plugin' && userDataRoot && isOverlapping(userDataRoot, target)) {
    return forbidden('插件目录不能与学习数据目录重叠', '请为插件单独指定一个目录，例如 D:\\StudyStudio\\plugins');
  }

  return { ok: true, code: '', message: '', path: target };
}

module.exports = {
  CODES,
  WINDOWS_SYSTEM_DIRS,
  normalizePath,
  samePath,
  isUnc,
  isInside,
  isOverlapping,
  probeWritable,
  probeFreeBytes,
  nearestExistingParent,
  forbidReason,
};