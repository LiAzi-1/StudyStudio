import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_KEYMAP, matchBinding } from './DeckExtras.jsx';

/**
 * 移动端 / 平板外接键盘输入框。
 *
 * - 触屏软键盘：走原生 input onChange
 * - 实体键盘：window 级 keydown（capture），按 event.code 取物理键位，
 *   即使中文输入法处于组合态也能直接敲英文（与桌面写作页一致）
 * - 首次检测到实体键盘后切到 inputMode="none"，避免再弹软键盘；
 *   右下角可手动切回触屏键盘
 */

const PUNCTUATION = {
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  Comma: [',', '<'],
  Period: ['.', '>'],
  Slash: ['/', '?'],
  Semicolon: [';', ':'],
  Quote: ["'", '"'],
  BracketLeft: ['[', '{'],
  BracketRight: [']', '}'],
  Backslash: ['\\', '|'],
  Backquote: ['`', '~'],
};

const SHIFT_DIGITS = { 1: '!', 2: '@', 3: '#', 4: '$', 5: '%', 6: '^', 7: '&', 8: '*', 9: '(', 0: ')' };

function charFromEvent(event) {
  const code = String(event.code || '');
  if (/^Key[A-Z]$/.test(code)) {
    const letter = code.slice(3);
    return event.shiftKey ? letter : letter.toLowerCase();
  }
  if (/^Digit[0-9]$/.test(code)) {
    const digit = code.slice(5);
    return event.shiftKey ? (SHIFT_DIGITS[digit] || digit) : digit;
  }
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (PUNCTUATION[code]) return PUNCTUATION[code][event.shiftKey ? 1 : 0];
  return '';
}

export default function TypingInput({
  value,
  onChange,
  onEnter,
  onPrev,
  onSpace,
  onEscape,
  onBackspaceEmpty,
  allowSpace = false,
  disabled = false,
  placeholder = '',
  className = 'm-input',
  autoFocus = true,
  keymap = DEFAULT_KEYMAP,
}) {
  const inputRef = useRef(null);
  const [physical, setPhysical] = useState(false);

  useEffect(() => {
    if (autoFocus && !disabled) {
      try { inputRef.current?.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }, [autoFocus, disabled]);

  useEffect(() => {
    if (disabled) return undefined;

    const handler = (event) => {
      const composing = event.isComposing || event.keyCode === 229;

      if (event.key === 'Backspace' || event.code === 'Backspace') {
        if (composing) return;
        event.preventDefault();
        setPhysical(true);
        if (value) onChange(value.slice(0, -1));
        else onBackspaceEmpty?.();
        return;
      }

      if (matchBinding(event, keymap.next)) {
        if (composing) return;
        event.preventDefault();
        setPhysical(true);
        onEnter?.();
        return;
      }

      if (matchBinding(event, keymap.prev)) {
        if (composing) return;
        event.preventDefault();
        setPhysical(true);
        onPrev?.();
        return;
      }

      if (matchBinding(event, keymap.clear)) {
        event.preventDefault();
        onEscape?.();
        return;
      }

      if (event.key === ' ' || event.code === 'Space') {
        if (composing) return;
        event.preventDefault();
        setPhysical(true);
        if (allowSpace) onChange(`${value} `);
        else onSpace?.();
        return;
      }

      const char = charFromEvent(event);
      if (!char) return;
      event.preventDefault();
      setPhysical(true);
      onChange(value + char);
    };

    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [value, disabled, allowSpace, onChange, onEnter, onPrev, onSpace, onEscape, onBackspaceEmpty, keymap]);

  return (
    <div className="m-typing-wrap">
      <input
        ref={inputRef}
        className={className}
        value={value}
        disabled={disabled}
        inputMode={physical ? 'none' : 'text'}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // 实体键盘已由 window 监听消费；这里只拦掉软键盘回车提交
          if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            onEnter?.();
          }
        }}
      />
      <button
        type="button"
        className={`m-typing-mode${physical ? ' physical' : ''}`}
        onClick={() => setPhysical((prev) => !prev)}
        title="切换实体键盘 / 触屏键盘"
      >
        {physical ? '⌨ 实体' : '触屏'}
      </button>
    </div>
  );
}