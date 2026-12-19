'use strict';
/**
 * 外置插件的「页面代码」运行协议：plugin://<pluginId>/web/<相对路径>
 *
 * 设计目标：让插件的前端页面代码随插件目录分发（<插件根>/<id>/web/），
 * 由宿主在运行时通过动态 import() 加载，而不是编进宿主打包产物里。
 *
 * 安全约束：
 * - 只允许读取 <插件根>/<pluginId>/web/ 目录内的文件，任何 ../ 越界都被拦下；
 * - 响应统一带 CORS 头，因为宿主页面可能是 http(dev) / file(prod) 源，
 *   跨源静态模块加载需要显式放行；
 * - 禁用缓存，插件更新后立即生效。
 */

const { protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const PLUGIN_SCHEME = 'plugin';

// 模块/资源常见 MIME：模块脚本必须是 text/javascript，否则浏览器拒绝当 ESM 执行。
const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/** 把相对路径解析到 baseDir 内部；越界返回 null */
function resolveInside(baseDir, relative) {
  const baseResolved = path.resolve(baseDir);
  const target = path.resolve(baseResolved, relative);
  const rel = path.relative(baseResolved, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return target;
}

function buildHeaders(filePath, upstream) {
  const headers = new Headers(upstream && upstream.headers ? upstream.headers : undefined);
  const ext = path.extname(filePath || '').toLowerCase();
  if (MIME[ext]) headers.set('Content-Type', MIME[ext]);
  else if (!headers.get('Content-Type')) headers.set('Content-Type', 'application/octet-stream');
  // 跨源模块加载：显式放行任何来源（插件只读自己 web 目录，风险可控）
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Cache-Control', 'no-store, max-age=0');
  headers.delete('ETag');
  headers.delete('Last-Modified');
  return headers;
}

/**
 * 注册 plugin:// 处理函数。必须在 app ready 之后调用；
 * 同时 main.js 里需通过 protocol.registerSchemesAsPrivileged 提前声明该 scheme。
 * @param {{ getRoot: () => string }} options getRoot 返回当前插件根目录
 */
function registerPluginProtocol({ getRoot } = {}) {
  protocol.handle(PLUGIN_SCHEME, async (request) => {
    let host = '';
    let pathname = '';
    try {
      const url = new URL(request.url);
      host = url.host; // plugin://<host>/... 中 host 即 pluginId
      pathname = url.pathname || '';
    } catch (_) {
      return new Response('Bad Request', { status: 400 });
    }

    let pluginId = '';
    let relative = '';
    try {
      pluginId = decodeURIComponent(host || '').trim();
      relative = decodeURIComponent(pathname || '').replace(/^\/+/, '');
    } catch (_) {
      return new Response('Bad Request', { status: 400 });
    }
    if (!pluginId || !relative) {
      return new Response('Not Found', { status: 404 });
    }

    const root = typeof getRoot === 'function' ? getRoot() : '';
    if (!root) return new Response('Plugin root unavailable', { status: 500 });

    // 只服务 <root>/<pluginId>/web/ 下的文件。URL 形如 plugin://<id>/web/plugin.js，
    // 因此 relative 已包含开头的 web/，这里以插件目录为基准解析，再强制落在 web/ 内。
    const pluginBase = path.join(root, pluginId);
    const webBase = path.join(pluginBase, 'web');
    const filePath = resolveInside(pluginBase, relative);
    if (!filePath) return new Response('Forbidden', { status: 403 });
    const relToWeb = path.relative(webBase, filePath);
    if (!relToWeb || relToWeb.startsWith('..') || path.isAbsolute(relToWeb)) {
      return new Response('Forbidden', { status: 403 });
    }

    let stat = null;
    try {
      stat = fs.statSync(filePath);
    } catch (_) {
      stat = null;
    }
    if (!stat || !stat.isFile()) {
      return new Response('Not Found', { status: 404 });
    }

    try {
      const upstream = await net.fetch(pathToFileURL(filePath).href);
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: buildHeaders(filePath, upstream),
      });
    } catch (error) {
      return new Response(`Plugin asset error: ${error && error.message ? error.message : error}`, { status: 500 });
    }
  });
}

module.exports = { PLUGIN_SCHEME, registerPluginProtocol, resolveInside };
