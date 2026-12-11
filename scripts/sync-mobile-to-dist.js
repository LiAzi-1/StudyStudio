'use strict';

/**
 * 把移动端构建产物同步到网关实际托管的 dist/。
 * 桌面 build 会清空 dist，因此发布顺序必须为：build -> build:mobile。
 * 只覆盖移动端入口与移动资源，不触碰桌面 index.html。
 */

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'dist-mobile');
const destDir = path.join(root, 'dist');

const ROOT_FILES = [
  'mobile.html',
  'mobile-icon-192.png',
  'mobile-icon-512.png',
  'mobile-manifest.webmanifest',
  'sw.js',
];

function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else if (entry.isFile()) copyFile(from, to);
  }
}

if (!fs.existsSync(srcDir)) {
  console.warn('[mobile] 未找到 dist-mobile，跳过同步到 dist');
  process.exit(0);
}

fs.mkdirSync(destDir, { recursive: true });
copyDir(path.join(srcDir, 'assets'), path.join(destDir, 'assets'));
for (const file of ROOT_FILES) {
  const from = path.join(srcDir, file);
  if (fs.existsSync(from)) copyFile(from, path.join(destDir, file));
}

console.log('[mobile] dist-mobile 已同步到 dist（mobile.html + assets + 图标/manifest/sw）');