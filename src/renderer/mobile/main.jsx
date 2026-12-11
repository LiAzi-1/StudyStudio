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

createRoot(document.getElementById('mobile-root')).render(<MobileRoot />);
// 局域网 HTTP 下部分浏览器不允许注册 Service Worker，失败时静默降级
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}