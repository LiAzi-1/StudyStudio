import { api } from '../api.js';

/**
 * 平板「我的科目」桥：把桌面 `window.openexam.subject` 的完整方法面
 * 安装成基于互通 HTTP 的实现，让复用的桌面 Subjects 页面直接工作。
 * 桌面专属文件/教材解析能力做安全降级（返回空），不阻断科目列表与增删改。
 */
const call = (method, payload) => api.desktopInvoke(method, payload);
const fn = (method) => (arg) => call(method, arg);

export function installSubjectBridge() {
  if (typeof window === 'undefined') return;
  const root = window.openexam || (window.openexam = {});
  const s = root.subject || (root.subject = {});

  s.save = (input) => call('subject.save', input);
  s.list = () => call('subject.list');
  s.get = (id) => call('subject.get', { id });
  s.stats = (id) => call('subject.stats', { id });
  s.remove = (id) => call('subject.remove', { id });

  // 教材解析流水线：桌面专属（文件系统 / 本地引擎），平板降级为空
  s.textbookPage = () => Promise.resolve({ ok: true, data: null });
  s.saveTextbook = () => Promise.resolve({ ok: true, data: null });
  s.saveTextbookPage = () => Promise.resolve({ ok: true, data: null });
  s.saveTextbookPageImage = () => Promise.resolve({ ok: true, data: null });
  s.saveTextbookFigures = () => Promise.resolve({ ok: true, data: null });
  s.mineruDetect = () => Promise.resolve({ available: false });
  s.parseTextbookLocal = () => Promise.resolve({ ok: false });
  s.textbookProgress = () => Promise.resolve({});
  s.failTextbook = () => Promise.resolve({ ok: true });
  s.resetTextbook = () => Promise.resolve({ ok: true });
  s.generateInventory = () => Promise.resolve({ ok: true, data: null });
  s.planInventory = () => Promise.resolve({ ok: true, data: null });
  s.chapterStructure = () => Promise.resolve({ ok: true, data: null });
  s.saveChapterStructure = () => Promise.resolve({ ok: true, data: null });
  s.rebuildChapterStructure = () => Promise.resolve({ ok: true, data: null });
  s.generateQuestions = () => Promise.resolve({ ok: true, data: null });

  // 进度事件：平板无桌面广播，返回空解除函数
  s.onMineruProgress = () => () => {};
  s.onQuestionsProgress = () => () => {};

  // 资料管理联动事件
  const materials = root.materials || (root.materials = {});
  if (!materials.onChanged) materials.onChanged = () => () => {};
}

export default installSubjectBridge;