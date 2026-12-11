import React from 'react';
import '../../styles.css';
import { DialogProvider } from '../../components/DialogProvider.jsx';
import { installOpenexamBridge } from './openexamBridge.js';

// 模块加载即安装通用 openexam 桥（专用桥已装的方法不会被覆盖）
installOpenexamBridge();

/**
 * 平板复用桌面页面的公共壳：保证桌面样式与 DialogProvider（useDialog）就位。
 * 各 XxxDesktop 只需把桌面页面组件放进这个壳并接好导航回调。
 */
export default function DesktopPage({ children }) {
  return <DialogProvider>{children}</DialogProvider>;
}
