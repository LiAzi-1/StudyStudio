import React from 'react';
import '../../styles.css';
import { DialogProvider } from '../../components/DialogProvider.jsx';
import Notes from '../../pages/Notes.jsx';
import { installNotesBridge } from './notesBridge.js';

// 模块加载即安装 window.openexam.note / obsidian 桥
installNotesBridge();

/**
 * 平板「笔记」：直接复用桌面 Notes 页面，保留内嵌 markdown 渲染 + Obsidian 跳转。
 */
export default function NotesDesktop() {
  return (
    <DialogProvider>
      <Notes />
    </DialogProvider>
  );
}