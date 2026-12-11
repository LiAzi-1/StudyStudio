'use strict';

const { isDeferredPluginId, getPluginDefinition } = require('./catalog.js');

const OLD_PLUGIN_ID = 'electrical-analysis';

const KIND_ROUTES = Object.freeze({
  circuit: 'circuit-diagram',
  'one-line': 'circuit-diagram',
  powerSystem: 'circuit-diagram',
  phasor: 'electrical-machines-diagram',
  control: 'automation-diagram',
  math: 'math-diagram',
});

/**
 * 确定性分类入口：给定引擎 kind 直接返回对应插件 id（不做关键词/模型判断）。
 * 供编排器在拿到 ir.kind 后校验/回退使用。
 * @returns {{pluginId:string, kind:string}|null}
 */
function classifyByKind(kind) {
  const kindId = String(kind === undefined || kind === null ? '' : kind).trim();
  if (!kindId) return null;
  const pluginId = KIND_ROUTES[kindId];
  return pluginId ? { pluginId, kind: kindId } : null;
}

function resolvePluginId({ pluginId, kind } = {}) {
  const id = String(pluginId === undefined || pluginId === null ? '' : pluginId).trim();
  const kindId = String(kind === undefined || kind === null ? '' : kind).trim();

  if (!id) {
    const direct = KIND_ROUTES[kindId];
    if (direct) return { ok: true, id: direct };
    return {
      ok: false,
      code: 'E_PLUGIN_ID_REQUIRED',
      message: '缺少插件 ID，无法确定使用哪个插件，请选择「电路图绘制」「电机学图示」或「自动控制原理绘图」',
    };
  }

  if (id === OLD_PLUGIN_ID) {
    const target = KIND_ROUTES[kindId];
    if (target) return { ok: true, id: target, mappedFrom: id };
    return {
      ok: false,
      code: 'E_PLUGIN_ID_RETIRED',
      message: '旧插件「电气类分析」已按类别拆分，请选择「电路图绘制」或「电机学图示」',
    };
  }

  if (isDeferredPluginId(id)) {
    const definition = getPluginDefinition(id);
    const name = definition ? definition.name : id;
    return {
      ok: false,
      code: 'E_PLUGIN_NOT_LAUNCHED',
      message: `「${name}」所属类别尚未上线，请使用本期已上线的「电路图绘制」或「电机学图示」`,
    };
  }

  return { ok: true, id };
}

module.exports = {
  OLD_PLUGIN_ID,
  KIND_ROUTES,
  classifyByKind,
  resolvePluginId,
};