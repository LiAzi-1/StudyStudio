'use strict';
/**
 * 移动端互通：静态资源托管（构建产物 dist/）。
 * 只读、防目录穿越，按扩展名返回 Content-Type。
 */

const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

function createStaticHandler({ root } = {}) {
  const rootDir = path.resolve(root || '.');

  function resolveSafe(urlPath) {
    let decoded = '';
    try {
      decoded = decodeURIComponent(String(urlPath || '').split('?')[0]);
    } catch {
      return null;
    }
    const rel = decoded.replace(/^\/+/, '');
    const target = path.resolve(rootDir, rel || 'index.html');
    if (target !== rootDir && !target.startsWith(rootDir + path.sep)) return null;
    return target;
  }

  function serve(req, res, urlPath) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return true;
    }
    let target = resolveSafe(urlPath);
    if (!target) return false;
    try {
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
        target = path.join(target, 'index.html');
      }
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return false;
      const stat = fs.statSync(target);
      const ext = path.extname(target).toLowerCase();
      const type = MIME[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') {
        res.end();
        return true;
      }
      fs.createReadStream(target).pipe(res);
      return true;
    } catch {
      return false;
    }
  }

  return { serve };
}

module.exports = { createStaticHandler, MIME };