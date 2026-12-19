import React, { useEffect, useState } from 'react';

const THEME_KEY = 'openexam_theme';
// 主题三态：light / dark / system（跟随系统）
const MODES = ['light', 'dark', 'system'];
const LABELS = { light: '浅色', dark: '深色', system: '跟随系统' };

function readMode() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (MODES.includes(saved)) return saved;
  } catch {
    /* localStorage 不可用时回退浅色（与桌面端一致） */
  }
  return 'light';
}

// 把「跟随系统」解析成实际生效的明暗
function resolveMode(mode) {
  if (mode !== 'system') return mode;
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'light';
  }
}

/**
 * 移动端主题切换：三态循环 深色 → 浅色 → 跟随系统，键与桌面端一致（openexam_theme）。
 * 选择「跟随系统」时会监听 prefers-color-scheme，系统切换明暗时自动跟随。
 */
export default function ThemeToggle({ className = '' }) {
  const [mode, setMode] = useState(readMode);

  useEffect(() => {
    const apply = () => {
      const resolved = resolveMode(mode);
      document.documentElement.dataset.theme = resolved;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', resolved === 'light' ? '#ece1c9' : '#0e1317');
    };
    apply();
    try {
      localStorage.setItem(THEME_KEY, mode);
    } catch {
      /* 存储失败时仍保留当前会话主题 */
    }
    let mq = null;
    const onChange = () => { if (mode === 'system') apply(); };
    if (mode === 'system' && typeof window !== 'undefined' && window.matchMedia) {
      mq = window.matchMedia('(prefers-color-scheme: light)');
      mq.addEventListener?.('change', onChange);
    }
    return () => { mq?.removeEventListener?.('change', onChange); };
  }, [mode]);

  const nextMode = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  const effective = resolveMode(mode);
  const glyph = mode === 'system' ? '◐' : effective === 'dark' ? '☀' : '☾';
  const title = `主题：${LABELS[mode]}（点击切换到${LABELS[nextMode]}）`;

  return (
    <button
      type="button"
      className={`m-theme-toggle${mode === 'system' ? ' is-system' : ''}${className ? ` ${className}` : ''}`}
      onClick={() => setMode((value) => MODES[(MODES.indexOf(value) + 1) % MODES.length])}
      title={title}
      aria-label={title}
    >
      {glyph}
    </button>
  );
}
