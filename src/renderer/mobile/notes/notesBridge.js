import { api } from '../api.js';

/**
 * 平板「笔记」桥：把桌面 `window.openexam.note` / `window.openexam.obsidian`
 * 的完整方法面安装成基于互通 HTTP 的实现，让复用的桌面 Notes 页面直接工作。
 * 返回形状与桌面 IPC 一致（由主进程 desktopBridge 保证）。
 */
const call = (method, payload) => api.desktopInvoke(method, payload);

export function installNotesBridge() {
  if (typeof window === 'undefined') return;
  const root = window.openexam || (window.openexam = {});

  const note = root.note || (root.note = {});
  note.list = (options) => call('note.list', options);
  note.get = (id) => call('note.get', { id });
  note.remove = (id) => call('note.remove', { id });
  note.tree = () => call('note.tree');
  note.tags = () => call('note.tags');
  note.search = (keyword, options) => call('note.search', { keyword, options });
  note.save = (input) => call('note.save', input);
  note.saveBatch = (input) => call('note.saveBatch', input);
  note.candidates = (options) => call('note.candidates', options);
  note.planEdit = (input) => call('note.planEdit', input);
  note.applyEdit = (input) => call('note.applyEdit', input);
  note.classify = (input) => call('note.classify', input);
  note.tutor = (input) => call('note.tutor', input);
  note.addImage = (input) => call('note.addImage', input);
  note.removeImage = (input) => call('note.removeImage', input);
  note.solveFigure = (input) => call('note.solveFigure', input);

  const obsidian = root.obsidian || (root.obsidian = {});
  obsidian.status = () => call('obsidian.status');
  obsidian.sync = () => call('obsidian.sync');
  obsidian.refresh = () => call('obsidian.refresh');
  obsidian.mindmap = () => call('obsidian.mindmap');
  obsidian.openNote = (id) => call('obsidian.openNote', { id });
  obsidian.notePath = (id) => call('obsidian.notePath', { id });
  obsidian.openVault = () => call('obsidian.openVault');
  obsidian.openMap = () => call('obsidian.openMap');

  const app = root.app || (root.app = {});
  if (!app.openExternal) app.openExternal = (url) => { try { window.open(url, '_blank'); } catch { /* 忽略 */ } };
}

export default installNotesBridge;