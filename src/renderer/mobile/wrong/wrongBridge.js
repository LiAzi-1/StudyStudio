import { api } from '../api.js';

/**
 * 平板「错题本」桥：把桌面 `window.openexam.db` / `window.openexam.review`
 * 的完整方法面安装成基于互通 HTTP 的实现，让复用的桌面 WrongBook 页面直接工作。
 * 返回形状与桌面 IPC 一致（由主进程 desktopBridge 保证）。
 */
const call = (method, payload) => api.desktopInvoke(method, payload);

export function installWrongBridge() {
  if (typeof window === 'undefined') return;
  const root = window.openexam || (window.openexam = {});

  const db = root.db || (root.db = {});
  db.getWrongQuestions = (options) => call('db.getWrongQuestions', options);
  db.getWrongQuestionById = (id) => call('db.getWrongQuestionById', { id });
  db.reviewWrongQuestion = (input) => call('db.reviewWrongQuestion', input);
  db.removeWrongQuestion = (input) => call('db.removeWrongQuestion', input);
  db.updateWrongQuestionTaxonomy = (input) => call('db.updateWrongQuestionTaxonomy', input);
  db.saveCustomWrongQuestion = (input) => call('db.saveCustomWrongQuestion', input);
  db.addWrongQuestion = (input) => call('db.addWrongQuestion', input);

  const review = root.review || (root.review = {});
  review.addToday = (id) => call('review.addToday', { id });
  review.getTodayQueue = () => call('review.getTodayQueue');
}

export default installWrongBridge;