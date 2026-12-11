'use strict';
/**
 * 备份密钥脱敏：默认导出不含完整 API Key。
 *
 * AI 设置以 JSON 文本存放在 app_settings(ai_settings).value；
 * 只对已知敏感字段做掩码，其它设置原样返回，保证备份仍可恢复。
 */

const MASK = '***';
const SECRET_FIELDS = new Set([
  'apiKey',
  'api_key',
  'apiSecret',
  'api_secret',
  'accessKey',
  'access_key',
  'secretKey',
  'secret_key',
  'token',
  'visionApiKey',
]);

function isMasked(value) {
  return value === MASK;
}

function maskValue(value) {
  return typeof value === 'string' && value && !isMasked(value) ? MASK : value;
}

function walkAndMask(target) {
  let changed = false;
  if (!target || typeof target !== 'object') return changed;
  Object.keys(target).forEach((key) => {
    const value = target[key];
    if (SECRET_FIELDS.has(key) && typeof value === 'string' && value && !isMasked(value)) {
      target[key] = MASK;
      changed = true;
      return;
    }
    if (value && typeof value === 'object') {
      changed = walkAndMask(value) || changed;
    }
  });
  return changed;
}

function parseSettings(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** 是否存在真实（非掩码）敏感字段 */
function hasSecret(value) {
  const parsed = parseSettings(value);
  if (!parsed) return false;
  let found = false;
  const walk = (target) => {
    if (found || !target || typeof target !== 'object') return;
    Object.keys(target).forEach((key) => {
      const current = target[key];
      if (SECRET_FIELDS.has(key) && typeof current === 'string' && current && !isMasked(current)) {
        found = true;
        return;
      }
      if (current && typeof current === 'object') walk(current);
    });
  };
  walk(parsed);
  return found;
}

/** 掩码后的整条 ai_settings（不可解析时原样返回） */
function maskSetting(value) {
  const parsed = parseSettings(value);
  if (!parsed) return value;
  walkAndMask(parsed);
  return JSON.stringify(parsed);
}

function isMaskedSetting(value) {
  const parsed = parseSettings(value);
  if (!parsed) return false;
  let masked = false;
  const walk = (target) => {
    if (masked || !target || typeof target !== 'object') return;
    Object.keys(target).forEach((key) => {
      const current = target[key];
      if (SECRET_FIELDS.has(key) && isMasked(current)) {
        masked = true;
        return;
      }
      if (current && typeof current === 'object') walk(current);
    });
  };
  walk(parsed);
  return masked;
}

/**
 * @param {Array<{key:string,value:string}>} rows app_settings 行
 * @param {{includeSecrets?: boolean}} options
 * @returns {{rows: Array, containsSecrets: boolean}}
 */
function sanitizeAppSettings(rows = [], options = {}) {
  const includeSecrets = Boolean(options.includeSecrets);
  const containsSecrets = rows.some((row) => row?.key === 'ai_settings' && hasSecret(String(row.value ?? '')));
  if (includeSecrets) return { rows, containsSecrets };
  const masked = rows.map((row) => {
    if (row?.key !== 'ai_settings') return row;
    return { ...row, value: maskSetting(String(row.value ?? '')) };
  });
  return { rows: masked, containsSecrets };
}

module.exports = {
  MASK,
  SECRET_FIELDS,
  isMasked,
  maskValue,
  maskSetting,
  isMaskedSetting,
  hasSecret,
  sanitizeAppSettings,
};