'use strict';
/**
 * 移动端插件网关：把插件清单里声明的 mobile 视图/动作，转成移动端可渲染的目录与可执行动作。
 *
 * 安全边界：
 * - 只列已启用、availability=ready 的插件；
 * - 动作只允许插件清单里显式声明的 builtin，不反射任意模块方法；
 * - 平台不内置任何插件适配，移动端能力完全由外部插件清单的 mobile 声明提供。
 */

const SUPPORTED_INTERFACE_VERSION = 1;
const MAX_RESULT_BYTES = 400 * 1024;

function createPluginGateway({ pluginsService, getAISettings } = {}) {
  function fail(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function listMobilePlugins() {
    if (!pluginsService || typeof pluginsService.scanAll !== 'function') return { plugins: [] };

    let summaries = [];
    try {
      summaries = pluginsService.listPlugins() || [];
    } catch {
      summaries = [];
    }
    const enabledMap = new Map(summaries.map((summary) => [summary.id, summary.enabled !== false]));

    let entries = [];
    try {
      const scanned = pluginsService.scanAll() || {};
      entries = scanned.entries || [];
    } catch {
      entries = [];
    }

    const plugins = [];
    for (const plugin of entries) {
      const id = String(plugin && plugin.id || '');
      if (!id) continue;
      const availability = plugin.availability || (plugin.invalid ? 'invalid' : 'ready');
      if (plugin.invalid || availability !== 'ready') continue;
      if (enabledMap.get(id) === false) continue;

      const mobile = plugin && plugin.mobile && typeof plugin.mobile === 'object' ? plugin.mobile : null;
      if (!mobile || !mobile.view) continue;

      const interfaceVersion = Number(mobile.interfaceVersion || 1);
      if (interfaceVersion > SUPPORTED_INTERFACE_VERSION) continue;

      plugins.push({
        id,
        name: plugin.name || id,
        version: plugin.version || '',
        description: plugin.description || '',
        label: mobile.label || plugin.name || id,
        order: Number.isFinite(Number(mobile.order))
          ? Number(mobile.order)
          : Number(plugin.entry && plugin.entry.order) || 100,
        interfaceVersion,
        view: mobile.view,
        form: mobile.form || null,
        list: mobile.list || null,
        detail: mobile.detail || null,
      });
    }

    plugins.sort((a, b) => a.order - b.order || String(a.label).localeCompare(String(b.label), 'zh-CN'));
    return { plugins };
  }

  function readPath(source, pathName) {
    return String(pathName || '').split('.').filter(Boolean)
      .reduce((value, key) => (value == null ? value : value[key]), source);
  }

  function resolveValue(value, input, previous) {
    if (typeof value !== 'string' || !value.startsWith('$')) return value;
    if (value.startsWith('$previous.')) return readPath(previous, value.slice('$previous.'.length));
    return input[value.slice(1)];
  }

  function resolveInput(map, input = {}, previous = null) {
    if (!map || typeof map !== 'object') return {};
    const out = {};
    for (const [key, value] of Object.entries(map)) {
      out[key] = resolveValue(value, input, previous);
    }
    return out;
  }

  function builtinActions() {
    return {
      extract: (payload) => pluginsService.extract({
        ...payload,
        settings: payload.settings || (typeof getAISettings === 'function' ? getAISettings() : undefined),
      }),
      solve: (payload) => pluginsService.solve(payload),
      explain: (payload) => pluginsService.explain(payload),
      transform: (payload) => pluginsService.transform(payload),
      solvePower: (payload) => pluginsService.solvePower(payload),
    };
  }

  function findPluginEntry(pluginId) {
    const scanned = pluginsService.scanAll() || {};
    return (scanned.entries || []).find((plugin) => plugin && plugin.id === pluginId) || null;
  }

  function findDeclaration(plugin, actionId) {
    const mobile = plugin && plugin.mobile && typeof plugin.mobile === 'object' ? plugin.mobile : null;
    if (!mobile) return null;
    const actions = Array.isArray(mobile.actions) ? mobile.actions : [];
    const declared = actions.find((item) => item && item.id === actionId);
    if (declared) return declared;
    const submit = mobile.form && mobile.form.submit;
    if (submit && (actionId === 'submit' || actionId === submit.id)) return submit;
    return null;
  }

  async function executePluginAction(pluginId, actionId, input = {}) {
    if (!pluginsService || typeof pluginsService.scanAll !== 'function') {
      throw fail('E_PLUGIN_UNAVAILABLE', '插件服务未就绪');
    }
    const plugin = findPluginEntry(pluginId);
    if (!plugin) throw fail('E_PLUGIN_NOT_FOUND', '插件不存在或尚未安装');
    if (plugin.invalid || (plugin.availability && plugin.availability !== 'ready')) {
      throw fail('E_PLUGIN_NOT_READY', '插件当前不可用');
    }

    const declaration = findDeclaration(plugin, actionId);
    if (!declaration) throw fail('E_PLUGIN_ACTION_NOT_FOUND', '插件未声明该移动端动作');

    const steps = Array.isArray(declaration.steps) ? declaration.steps.filter(Boolean) : [];
    if (steps.length > 8) throw fail('E_PLUGIN_STEPS_TOO_MANY', '插件动作步骤过多');

    let result = null;
    let builtin = String(declaration.builtin || '');
    const chain = [];

    if (steps.length) {
      let previous = null;
      for (const step of steps) {
        const stepBuiltin = String(step && step.builtin || '');
        const handlers = builtinActions();
        if (!stepBuiltin || !handlers[stepBuiltin]) {
          throw fail('E_PLUGIN_STEP_UNSUPPORTED', '平台不支持该步骤动作类型');
        }
        const stepPayload = {
          ...resolveInput(step.input, input, previous),
          pluginId,
        };
        const stepResult = await handlers[stepBuiltin](stepPayload);
        if (!stepResult || stepResult.success === false) {
          throw fail(stepResult && stepResult.code || 'E_PLUGIN_STEP_FAILED', stepResult && stepResult.error || '插件步骤执行失败');
        }
        previous = stepResult;
        chain.push({ builtin: stepBuiltin });
      }
      result = previous;
      builtin = 'steps';
    } else {
      const handlers = builtinActions();
      if (!builtin || !handlers[builtin]) {
        throw fail('E_PLUGIN_ACTION_UNSUPPORTED', '平台不支持该动作类型');
      }
      const payload = {
        ...resolveInput(declaration.input, input),
        pluginId,
      };
      result = await handlers[builtin](payload);
      if (!result || result.success === false) {
        throw fail(result && result.code || 'E_PLUGIN_ACTION_FAILED', result && result.error || '插件动作执行失败');
      }
    }

    let size = 0;
    try {
      size = Buffer.byteLength(JSON.stringify(result));
    } catch {
      throw fail('E_PLUGIN_RESULT_NOT_SERIALIZABLE', '插件动作返回了无法序列化的结果');
    }
    if (size > MAX_RESULT_BYTES) throw fail('E_PLUGIN_RESULT_TOO_LARGE', '插件动作结果过大');

    return { action: actionId, builtin, result, chain };
  }

  return { listMobilePlugins, executePluginAction };
}

module.exports = { SUPPORTED_INTERFACE_VERSION, MAX_RESULT_BYTES, createPluginGateway };