// 渲染层 ESM 入口：把 CommonJS 模型转成具名导出，主进程与测试仍直接用 model.cjs。
// Vite dev 不转换源码里的 .cjs，model/layout 会以副作用方式挂到 globalThis。
import './model.cjs';
import './layout.cjs';
const model = globalThis.__STUDYSTUDIO_CIRCUIT_MODEL__;
const layout = globalThis.__STUDYSTUDIO_CIRCUIT_LAYOUT__;

export const {
  VERSION,
  createEmptyCircuit,
  normalizeCircuit,
  portAbsolute,
  portOutward,
  portMapOf,
  componentMap,
  ownerMap,
  wirePoints,
  isOrthogonal,
  orthogonalizePath,
  routeWire,
  isValidConnection,
  validateCircuit,
  applyAction,
  createHistory,
  commitHistory,
  undoHistory,
  redoHistory,
  diffCircuit,
  mergeRegeneration,
  serializeCircuit,
  deserializeCircuit,
  circuitFromPowerIr,
  powerIrFromCircuit,
} = model;

export const { layoutPowerIr, layoutPowerGraph, LAYOUT_VERSION } = layout;

export default model;
