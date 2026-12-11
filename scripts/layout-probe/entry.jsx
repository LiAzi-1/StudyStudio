import React from 'react';
import { createRoot } from 'react-dom/client';
import CircuitEditor from '../../src/renderer/components/CircuitEditor.jsx';

let root = null;

window.__mount = (ir) => {
  const host = document.getElementById('host');
  if (root) {
    try { root.unmount(); } catch { /* ignore */ }
    root = null;
  }
  host.innerHTML = '';
  root = createRoot(host);
  root.render(React.createElement(CircuitEditor, { ir, editable: false, height: 560 }));
  return true;
};
