'use strict';

/**
 * 能力适配层：把每个「解题类插件」包成统一的 capability，隐藏各引擎的异构 IR。
 *
 * 设计边界（与方案一致）：
 *   - 引擎层零改动：extract / solve / transform / solvePower 直接复用 index.js 现有实现；
 *   - 只做「插件 → 统一能力」的映射，不合并引擎、不改引擎内部；
 *   - math-diagram（函数图）不属于解题工作台，仍留在笔记配图链路。
 */

const { getPluginDefinition } = require('./catalog.js');

// 纳入统一 AI 工作台的解题插件（math-diagram 不纳入）
const WORKBENCH_PLUGIN_IDS = Object.freeze([
  'circuit-diagram',
  'electrical-machines-diagram',
  'automation-diagram',
]);

// 每个插件的能力规格：可用引擎 + 是否必须先确认原图（电力系统）
const CAPABILITY_SPECS = Object.freeze({
  'circuit-diagram': Object.freeze({
    engines: Object.freeze(['circuit', 'one-line', 'powerSystem']),
    requiresOriginalConfirm: true,
  }),
  'electrical-machines-diagram': Object.freeze({
    engines: Object.freeze(['phasor']),
    requiresOriginalConfirm: false,
  }),
  'automation-diagram': Object.freeze({
    engines: Object.freeze(['control']),
    requiresOriginalConfirm: false,
  }),
});

/** 延迟加载 index.js：避免与 index.js 之间的加载期循环依赖。 */
function pluginsModule() {
  return require('./index.js');
}

function normalizeId(pluginId) {
  return String(pluginId === undefined || pluginId === null ? '' : pluginId).trim();
}

function isWorkbenchPlugin(pluginId) {
  return WORKBENCH_PLUGIN_IDS.includes(normalizeId(pluginId));
}

/**
 * 取某个插件的统一能力。不支持返回 null。
 * 包装方法内部才 require index.js，保证 getCapability 本身无重依赖。
 */
function getCapability(pluginId) {
  const id = normalizeId(pluginId);
  const spec = CAPABILITY_SPECS[id];
  if (!spec) return null;
  const definition = getPluginDefinition(id);
  const engines = spec.engines.slice();
  return {
    id,
    name: definition?.name || id,
    engines,
    requiresOriginalConfirm: Boolean(spec.requiresOriginalConfirm),
    validateKind(kind) {
      return engines.includes(String(kind === undefined || kind === null ? '' : kind).trim());
    },
    extract: (args) => pluginsModule().extract({ ...(args || {}), pluginId: id }),
    solve: (args) => pluginsModule().solve({ ...(args || {}), pluginId: id }),
    transform: (args) => pluginsModule().transform({ ...(args || {}), pluginId: id }),
    solvePower: (args) => pluginsModule().solvePower({ ...(args || {}), pluginId: id }),
  };
}

/**
 * 列出某科目可用的解题能力（已启用的工作台插件）。
 * 先按科目匹配；为空时退回全部已启用插件，再过滤到工作台插件。
 *
 * @param {string} subjectId
 * @param {{plugins?: object}} [deps] 注入 index 模块以便单测，默认 require index。
 */
function listCapabilities(subjectId, deps = {}) {
  const api = deps.plugins || pluginsModule();
  let summaries = [];
  try {
    const subjectResult = typeof api.forSubject === 'function' ? api.forSubject(subjectId) : null;
    if (subjectResult && subjectResult.success && Array.isArray(subjectResult.plugins)) {
      summaries = subjectResult.plugins;
    }
  } catch {
    summaries = [];
  }
  if (!summaries.length) {
    try {
      const listed = typeof api.listPlugins === 'function' ? api.listPlugins() : null;
      if (Array.isArray(listed)) summaries = listed;
    } catch {
      summaries = [];
    }
  }
  return summaries
    .filter((plugin) => plugin && WORKBENCH_PLUGIN_IDS.includes(plugin.id) && Array.isArray(plugin.engines) && plugin.engines.length)
    .filter((plugin) => plugin.enabled !== false)
    .map((plugin) => ({
      id: plugin.id,
      name: plugin.name || plugin.id,
      engines: plugin.engines
        .map((engine) => (typeof engine === 'string' ? engine : engine && engine.id))
        .filter(Boolean),
      match: plugin.match || { keywords: [], priority: 0 },
      entry: plugin.entry || { modes: ['workbench'] },
    }));
}

module.exports = {
  WORKBENCH_PLUGIN_IDS,
  CAPABILITY_SPECS,
  isWorkbenchPlugin,
  getCapability,
  listCapabilities,
};
