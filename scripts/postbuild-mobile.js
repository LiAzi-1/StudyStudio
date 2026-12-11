'use strict';

// Capacitor 壳默认加载 webDir/index.html；移动端构建入口仍保留 mobile.html（浏览器可直接访问）。
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', 'dist-mobile');
const source = path.join(root, 'mobile.html');
const target = path.join(root, 'index.html');

if (fs.existsSync(source)) {
  fs.copyFileSync(source, target);
  console.log('[mobile] dist-mobile/index.html 已生成');
} else {
  console.warn('[mobile] 未找到 dist-mobile/mobile.html，跳过 index.html 生成');
}