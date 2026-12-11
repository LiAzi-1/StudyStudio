import React from 'react';
import MobileApp from './MobileApp.jsx';
import TabletApp from './TabletApp.jsx';
import { useDeviceMode } from './useDeviceMode.js';

export default function MobileRoot() {
  const { isTablet } = useDeviceMode();
  return isTablet ? <TabletApp /> : <MobileApp />;
}