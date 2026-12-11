import React, { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 统一反馈组件：加载 / 错误 / 空状态。
 * 错误文案按「发生了什么 / 影响什么 / 下一步」三段式组织，优先读取 AppError 的 code / hint。
 */

export function LoadingState({ loadingDelay = 500, message = '加载中…' }) {
  const [visible, setVisible] = useState(loadingDelay <= 0);
  useEffect(() => {
    if (loadingDelay <= 0) {
      setVisible(true);
      return undefined;
    }
    const timer = setTimeout(() => setVisible(true), loadingDelay);
    return () => clearTimeout(timer);
  }, [loadingDelay]);
  if (!visible) return null;
  return <div className="loading-state">{message}</div>;
}

export function ErrorState({ error, onRetry, title }) {
  const message = error?.message || String(error || '未知错误');
  const hint = error?.hint || '';
  const code = error?.code || '';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: 10, background: 'var(--danger-soft)', color: 'var(--danger)', fontSize: 13 }}>
      <strong>{title || '操作失败'}</strong>
      <span>{message}</span>
      {hint ? <span style={{ opacity: 0.8, fontSize: 12 }}>下一步：{hint}</span> : null}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        {onRetry ? (
          <button type="button" onClick={onRetry} style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid var(--danger)', background: 'transparent', color: 'var(--danger)', cursor: 'pointer' }}>重试</button>
        ) : null}
        {code ? <span style={{ fontSize: 11, opacity: 0.7 }}>错误码：{code}</span> : null}
      </div>
    </div>
  );
}

export function EmptyState({ icon, title = '暂无数据', reason = '', cta = null }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: 32, color: 'var(--muted)', fontSize: 13 }}>
      {icon || null}
      <strong style={{ color: 'var(--text)' }}>{title}</strong>
      {reason ? <span style={{ fontSize: 12 }}>{reason}</span> : null}
      {cta || null}
    </div>
  );
}

/**
 * 异步动作四态：idle / loading / success / error。
 * 失败不抛给调用方，调用方读取 status / error，并通过 retry 重试。
 */
export function useAsyncAction(fn, options = {}) {
  const { loadingDelay = 500 } = options;
  const [state, setState] = useState({ status: 'idle', error: null, data: null });
  const fnRef = useRef(fn);
  const lastArgs = useRef([]);
  const mounted = useRef(true);

  fnRef.current = fn;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const run = useCallback(async (...args) => {
    lastArgs.current = args;
    setState({ status: 'loading', error: null, data: null });
    try {
      const data = await fnRef.current(...args);
      if (mounted.current) setState({ status: 'success', error: null, data });
      return { ok: true, data };
    } catch (error) {
      if (mounted.current) setState({ status: 'error', error, data: null });
      return { ok: false, error };
    }
  }, []);

  const retry = useCallback(() => run(...lastArgs.current), [run]);
  const reset = useCallback(() => setState({ status: 'idle', error: null, data: null }), []);

  return {
    run,
    retry,
    reset,
    loadingDelay,
    status: state.status,
    error: state.error,
    data: state.data,
  };
}