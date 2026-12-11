import { useEffect, useState } from 'react';

/**
 * 设备模式检测：横版（tablet）/ 竖屏（portrait）。
 *
 * 移动端只做横版布局：
 *  - 竖屏触屏设备（pointer: coarse 且 height > width）→ 竖屏旋转引导，不再提供竖版 UI。
 *  - 其余一律横版（TabletApp）：横屏手机/平板、桌面浏览器窗口（即便较窄）。
 *  - pointer: coarse 仅命中以触屏为主输入的设备；触屏笔记本主指针是鼠标，不会被误判为竖屏手机。
 */
export function detectDeviceMode() {
  if (typeof window === 'undefined') {
    return { mode: 'tablet', isTablet: true, width: 0, height: 0, dpr: 1, coarse: false };
  }
  const width = window.innerWidth;
  const height = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const isPortrait = height > width;
  const isTablet = !(isPortrait && coarse);
  return { mode: isTablet ? 'tablet' : 'portrait', isTablet, width, height, dpr, coarse };
}

export function useDeviceMode() {
  const [info, setInfo] = useState(() => detectDeviceMode());
  useEffect(() => {
    const update = () => setInfo(detectDeviceMode());
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);
  return info;
}
