/**
 * 数据回收站：模板、旧库空表、插件删除记录等非目录类数据的统一回收站。
 *
 * 与插件回收站（目录移入 .studystudio/trash）保持一致的口径：
 * 保留 30 天或同类最近 5 次删除，期间可恢复；超过期限自动清理。
 *
 * 每种数据通过 register() 注入恢复 / 彻底删除的实现，
 * 回收站本身只负责记录与调度。
 */
const fs = require('fs');
const path = require('path');

const RETENTION_DAYS = 30;
const RETENTION_COUNT = 5;

let ctx = { stateFile: '' };
const handlers = new Map();

function init(options = {}) {
  ctx = { stateFile: options.stateFile || path.join(options.stateDir || '.', 'data-trash.json') };
  return { stateFile: ctx.stateFile };
}

function register(kind, handler = {}) {
  handlers.set(kind, handler);
}

function readAll() {
  try {
    const parsed = JSON.parse(fs.readFileSync(ctx.stateFile, 'utf8'));
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function writeAll(items) {
  try {
    fs.mkdirSync(path.dirname(ctx.stateFile), { recursive: true });
    const file = ctx.stateFile;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ items }, null, 2), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
    return true;
  } catch (error) {
    console.warn('[数据回收站] 写入失败:', error?.message || error);
    return false;
  }
}

/** 过期或同类超过 5 条的最旧记录直接清理 */
function prune(items) {
  const now = Date.now();
  const kept = [];
  const seen = new Map();
  for (const item of items) {
    const time = Date.parse(item.deletedAt || '') || 0;
    if (now - time > RETENTION_DAYS * 24 * 3600 * 1000) continue;
    const used = seen.get(item.kind) || 0;
    if (used >= RETENTION_COUNT) continue;
    seen.set(item.kind, used + 1);
    kept.push(item);
  }
  return kept;
}

const KIND_LABELS = {
  'writing-template': '写作模板',
  'paper': '真题卷',
  'paper-sentence': '长难句',
  'legacy-tables': '旧库空表',
  'plugin-tombstone': '插件删除记录',
};

function listItems() {
  const items = prune(readAll());
  writeAll(items);
  return {
    ok: true,
    retainDays: RETENTION_DAYS,
    retainCount: RETENTION_COUNT,
    items: items.map((item) => ({
      id: item.id,
      kind: item.kind,
      kindLabel: KIND_LABELS[item.kind] || item.kind,
      label: item.label,
      detail: item.detail || '',
      deletedAt: item.deletedAt,
      expiresAt: new Date((Date.parse(item.deletedAt || '') || Date.now()) + RETENTION_DAYS * 24 * 3600 * 1000).toISOString(),
    })),
  };
}

function pushItem({ kind, label, detail = '', payload = null } = {}) {
  if (!kind || !label) return { ok: false, error: '回收站条目缺少类型或名称' };
  const items = prune(readAll());
  const item = {
    id: `trash_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    kind,
    label: String(label),
    detail: String(detail || ''),
    payload,
    deletedAt: new Date().toISOString(),
  };
  items.unshift(item);
  writeAll(prune(items));
  return { ok: true, item: { id: item.id } };
}

function restoreItem({ id } = {}) {
  const items = readAll();
  const item = items.find((row) => row.id === id);
  if (!item) return { ok: false, error: '回收站里没有这条记录（可能已过期清理）' };
  const handler = handlers.get(item.kind);
  if (!handler?.restore) return { ok: false, error: '这类数据暂不支持恢复' };
  let result;
  try {
    result = handler.restore(item);
  } catch (error) {
    return { ok: false, error: `恢复失败：${error.message}` };
  }
  if (result && result.success === false) return { ok: false, error: result.error || '恢复失败' };
  writeAll(items.filter((row) => row.id !== id));
  return { ok: true, item: { id: item.id, label: item.label } };
}

function removeItem({ id } = {}) {
  const items = readAll();
  const item = items.find((row) => row.id === id);
  if (!item) return { ok: false, error: '回收站里没有这条记录' };
  const handler = handlers.get(item.kind);
  try {
    handler?.purge?.(item);
  } catch (error) {
    return { ok: false, error: `删除失败：${error.message}` };
  }
  writeAll(items.filter((row) => row.id !== id));
  return { ok: true };
}

module.exports = {
  init,
  register,
  listItems,
  pushItem,
  restoreItem,
  removeItem,
  KIND_LABELS,
  RETENTION_DAYS,
  RETENTION_COUNT,
};
