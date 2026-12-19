'use strict';
/**
 * W7 - AI 请求注册表：把前端生成的 requestId 映射到 AbortController。
 * 统一支持「取消 / 换模型重试时中断旧请求」；只在内存中存活，不落库、不写业务数据。
 */
const tasks = new Map();

function keyOf(requestId) {
  return String(requestId || '').trim();
}

/** 启动一个任务，返回其 AbortController（无 requestId 时返回 null）。 */
function start(requestId) {
  const id = keyOf(requestId);
  if (!id) return null;
  // 同一 requestId 重复启动：先中断旧的，避免悬挂请求
  const existing = tasks.get(id);
  if (existing) {
    try { existing.abort(); } catch { /* ignore */ }
    tasks.delete(id);
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  if (controller) tasks.set(id, controller);
  return controller;
}

/** 任务结束（无论成功失败）清理登记，避免内存泄漏。 */
function finish(requestId) {
  const id = keyOf(requestId);
  if (id) tasks.delete(id);
}

/** 取消：中断并清理。返回是否确实取消到了任务。 */
function cancel(requestId) {
  const id = keyOf(requestId);
  if (!id) return false;
  const controller = tasks.get(id);
  if (!controller) return false;
  try { controller.abort(); } catch { /* ignore */ }
  tasks.delete(id);
  return true;
}

/** 合并多个 AbortSignal：任一触发即中断；优先用 AbortSignal.any，旧运行时手写兜底。 */
function combine(...signals) {
  const list = signals.filter(Boolean);
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    try { return AbortSignal.any(list); } catch { /* 落到下面的兜底 */ }
  }
  const controller = new AbortController();
  const abort = () => { try { controller.abort(); } catch { /* ignore */ } };
  for (const signal of list) {
    if (signal.aborted) { abort(); break; }
    signal.addEventListener('abort', abort, { once: true });
  }
  return controller.signal;
}

module.exports = { start, finish, cancel, combine };
