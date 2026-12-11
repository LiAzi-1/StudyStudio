import React, { useEffect, useState } from 'react';

const THEME_KEY = 'openexam_theme';

function readTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    /* localStorage 不可用时回退浅色 */
  }
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/**
 * 移动端主题切换：键与桌面端一致（openexam_theme），默认浅色，与桌面主题令牌对齐。
 */
export default function ThemeToggle({ className = '' }) {
  const [theme, setTheme] = useState(readTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* 存储失败时仍保留当前会话主题 */
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#ffffff' : '#1e1e24');
  }, [theme]);

  const nextLabel = theme === 'dark' ? '切换到浅色' : '切换到深色';

  return (
    <button
      type="button"
      className={`m-theme-toggle${className ? ` ${className}` : ''}`}
      onClick={() => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))}
      title={nextLabel}
      aria-label={nextLabel}
    >
      {theme === 'dark' ? '☀' : '☾'}
    </button>
  );
}