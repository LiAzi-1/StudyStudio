'use strict';

/** 统一的电路 IR 夹具：只拼结构，不做任何样式/坐标补全 */
function buildCircuit({ nodes = [], elements = [], port = null } = {}) {
  return { kind: 'circuit', nodes, elements, port };
}

function nodeVoltage(result, id) {
  const item = (result?.nodeVoltages || []).find((entry) => entry.node === id);
  return item ? item.voltage : NaN;
}

function assertClose(actual, expected, tol = 1e-6, message = '') {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tol) {
    throw new Error(`${message || '数值不匹配'}：期望 ${expected}，实际 ${actual}（容差 ${tol}）`);
  }
}

module.exports = { buildCircuit, nodeVoltage, assertClose };