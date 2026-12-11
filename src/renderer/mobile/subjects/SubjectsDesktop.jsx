import React from 'react';
import '../../styles.css';
import { DialogProvider } from '../../components/DialogProvider.jsx';
import Subjects from '../../pages/Subjects.jsx';
import { installSubjectBridge } from './subjectsBridge.js';

// 模块加载即安装 window.openexam.subject 桥
installSubjectBridge();

/**
 * 平板「我的科目」：直接复用桌面 Subjects 页面（1125 行），
 * 数据经互通 HTTP 与桌面同源；教材解析等桌面专属能力降级为空。
 */
export default function SubjectsDesktop() {
  return (
    <DialogProvider>
      <Subjects onNavigate={() => {}} />
    </DialogProvider>
  );
}