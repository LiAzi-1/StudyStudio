'use strict';
/**
 * 插件 AI 动作注册表：插件（启用时）向平台注册自己的 AI 动作用法。
 * 平台 assistantAgent / 前端只认“已启用插件”注册的动作；插件未启用则这些动作不存在。
 */
const providers = new Map();

function register(pluginId, { enabled, actions } = {}) {
  if (!pluginId) return;
  const map = new Map();
  for (const action of Array.isArray(actions) ? actions : []) {
    if (action && action.type) map.set(action.type, action);
  }
  providers.set(String(pluginId), {
    enabled: typeof enabled === 'function' ? enabled : () => true,
    actions: map,
  });
}

function unregister(pluginId) {
  providers.delete(String(pluginId));
}

function enabledProviders() {
  const out = [];
  for (const entry of providers.values()) {
    let ok = true;
    try { ok = entry.enabled(); } catch { ok = false; }
    if (ok) out.push(entry);
  }
  return out;
}

function findAction(type) {
  const key = String(type || '');
  for (const provider of enabledProviders()) {
    if (provider.actions.has(key)) return provider.actions.get(key);
  }
  return null;
}

function listActions() {
  const out = [];
  for (const [pluginId, entry] of [...providers.entries()]) {
    let ok = true;
    try { ok = entry.enabled(); } catch { ok = false; }
    if (!ok) continue;
    for (const action of entry.actions.values()) {
      out.push({ pluginId, type: action.type, label: action.label || action.type, describe: action.describe ? null : '' });
    }
  }
  return out;
}

function promptBlock() {
  const blocks = [];
  for (const provider of enabledProviders()) {
    for (const action of provider.actions.values()) {
      if (action.prompt) blocks.push(action.prompt);
    }
  }
  return blocks.join('\n\n');
}

module.exports = { register, unregister, findAction, listActions, promptBlock };