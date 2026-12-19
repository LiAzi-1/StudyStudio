import React from 'react';
import { createRoot } from 'react-dom/client';
import MobileRoot from './MobileRoot.jsx';
import 'katex/dist/katex.min.css';
import './theme.css';
import './mobile.css';
import './tablet-theme.css';
import './tablet-layout.css';
import './pair-ui.css';
import './overrides.css';
// 平板端复用桌面页面组件（Today/Analytics/... 直接渲染），需一并加载桌面纸感令牌与组件皮肤，
// 让这些页面在移动端也呈现同一套「奶油纸 + 手绘」语言；桌面外壳选择器(.app/.rail)在平板不存在，不会冲突。
import '../paper-theme.css';
import './paper-mobile-theme.css';
import { getColorBlind, applyColorBlind, disableSpellcheck } from '../utils/a11yPrefs.js';

// W12：恢复色盲友好配色，并全局关闭拼写检查
applyColorBlind(getColorBlind());
disableSpellcheck();

createRoot(document.getElementById('mobile-root')).render(<MobileRoot />);
// 局域网 HTTP 下部分浏览器不允许注册 Service Worker，失败时静默降级
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}