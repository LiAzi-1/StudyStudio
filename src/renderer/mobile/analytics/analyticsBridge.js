import { api } from '../api.js';

/**
 * 平板「分析报告」桥：把桌面 `window.openexam.db` 的
 * getPracticeStats / getCategoryStats / getSmartRecommend
 * 映射到互通 HTTP 接口，返回形状与桌面 IPC 一致。
 */
const call = (method, payload) => api.desktopInvoke(method, payload);

export function installAnalyticsBridge() {
  if (typeof window === 'undefined') return;
  const root = window.openexam || (window.openexam = {});
  const db = root.db || (root.db = {});
  db.getPracticeStats = () => call('db.getPracticeStats');
  db.getCategoryStats = () => call('db.getCategoryStats');
  db.getSmartRecommend = (options) => call('db.getSmartRecommend', options);
}

export default installAnalyticsBridge;