/**
 * 外置插件打包替身：`import ... from "react/jsx-runtime"` → 宿主同一份 JSX 运行时。
 * 关键：若让 Vite 打包真实的 react/jsx-runtime，它的 CJS 实现会 require("react")，
 * 绕过 alias 把一整份 React 打进插件，导致双 React 实例（hooks 报错）。这里统一指向宿主。
 * 仅用于插件构建，不参与宿主打包。
 */
const H = (typeof window !== "undefined" && window.__STUDIO_HOST__) || {};
const J = H.jsxRuntime || {};

export const jsx = J.jsx;
export const jsxs = J.jsxs;
export const jsxDEV = J.jsxDEV || J.jsx;
export const Fragment = J.Fragment;
