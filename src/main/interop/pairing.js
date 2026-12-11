'use strict';
/**
 * 移动端互通：配对码与令牌。
 *
 * 桌面端开启互通时生成一次性 6 位配对码（短时有效），手机用它换 24h 令牌；
 * 关闭互通即 revokeAll，令牌全部作废。纯逻辑，不依赖 electron，便于单测。
 */

const crypto = require('crypto');

const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function newPairCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function newToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function timingEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function createPairing({ now = () => Date.now() } = {}) {
  let pairCode = '';
  let pairExpiresAt = 0;
  const tokens = new Map();

  function issuePairCode() {
    pairCode = newPairCode();
    pairExpiresAt = now() + PAIR_CODE_TTL_MS;
    return { code: pairCode, expiresAt: new Date(pairExpiresAt).toISOString() };
  }

  function verifyPairCode(code) {
    if (!pairCode) return false;
    if (now() > pairExpiresAt) {
      pairCode = '';
      pairExpiresAt = 0;
      return false;
    }
    return timingEqual(code, pairCode);
  }

  function consumePairCode() {
    pairCode = '';
    pairExpiresAt = 0;
  }

  function issueToken() {
    const token = newToken();
    const expiresAt = now() + TOKEN_TTL_MS;
    tokens.set(token, expiresAt);
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  function verifyToken(token) {
    const key = String(token || '');
    if (!key) return false;
    const expiresAt = tokens.get(key);
    if (!expiresAt) return false;
    if (now() > expiresAt) {
      tokens.delete(key);
      return false;
    }
    return true;
  }

  function revokeAll() {
    pairCode = '';
    pairExpiresAt = 0;
    tokens.clear();
  }

  function status() {
    return {
      pairCodeActive: Boolean(pairCode) && now() <= pairExpiresAt,
      activeTokens: [...tokens.values()].filter((expiresAt) => expiresAt > now()).length,
    };
  }

  return {
    issuePairCode,
    verifyPairCode,
    consumePairCode,
    issueToken,
    verifyToken,
    revokeAll,
    status,
  };
}

module.exports = {
  PAIR_CODE_TTL_MS,
  TOKEN_TTL_MS,
  newPairCode,
  newToken,
  timingEqual,
  createPairing,
};