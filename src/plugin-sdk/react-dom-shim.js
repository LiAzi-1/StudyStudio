/**
 * 外置插件打包替身：`import ... from "react-dom"` → 宿主同一份 react-dom。
 * 仅用于插件构建，不参与宿主打包。
 */
const H = (typeof window !== "undefined" && window.__STUDIO_HOST__) || {};
const RD = H.ReactDOM || {};

export default RD;

export const createPortal = RD.createPortal;
export const flushSync = RD.flushSync;
export const version = RD.version;
export const findDOMNode = RD.findDOMNode;
export const hydrate = RD.hydrate;
export const render = RD.render;
export const unmountComponentAtNode = RD.unmountComponentAtNode;
export const unstable_batchedUpdates = RD.unstable_batchedUpdates;
