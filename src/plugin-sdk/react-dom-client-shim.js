/**
 * 外置插件打包替身：`import ... from "react-dom/client"` → 宿主同一份 react-dom/client。
 * 仅用于插件构建，不参与宿主打包。
 */
const H = (typeof window !== "undefined" && window.__STUDIO_HOST__) || {};
const RDC = H.ReactDOMClient || {};

export default RDC;

export const createRoot = RDC.createRoot;
export const hydrateRoot = RDC.hydrateRoot;
export const version = RDC.version;
