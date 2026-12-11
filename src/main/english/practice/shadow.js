'use strict';
/**
 * 跟打（shadow）目标切分与逐 token 差异（T-M1-03）。
 * 只读 focus_en；不产生 verdict/rating/nextDueAt，不写任何调度数据。
 */

const { segmentPattern } = require('../phrase/segment.js');

function normalizeToken(token) {
  return String(token == null ? '' : token).toLowerCase().replace(/[^a-z0-9']/g, '');
}

function toSegments(tokens) {
  const segments = [];
  for (const token of tokens) {
    if (token.kind === 'fixed') {
      segments.push({ kind: 'fixed', text: token.text, tokens: [token.text] });
    } else if (token.kind === 'placeholder') {
      segments.push({ kind: 'placeholder', text: token.text, tokens: [] });
    }
  }
  return segments;
}

function buildShadowTarget(focusEn) {
  const display = String(focusEn == null ? '' : focusEn).trim();
  if (!display) return { ok: false, disabledReason: 'E-PRAC-001', segments: [], fixedTokens: [], mode: 'sentence' };
  const parsed = segmentPattern(display);
  const segments = toSegments(parsed.tokens || []);
  const fixedTokens = segments.filter((item) => item.kind === 'fixed').flatMap((item) => item.tokens);
  const mode = display.length > 120 || fixedTokens.length > 40 ? 'word' : 'sentence';
  if (!fixedTokens.length) {
    return { ok: false, disabledReason: 'E-PRAC-001', segments, fixedTokens, mode };
  }
  return { ok: true, display, mode, segments, fixedTokens };
}

/**
 * @returns {{ok:boolean, hitRatio:number, isCompleted:boolean, states:Array, extra:string[], targetTokens:number, correctTokens:number, incompleteReason?:string}}
 */
function diffShadow(userAnswer, target) {
  if (!target || !target.ok) {
    return { ok: false, incompleteReason: target?.disabledReason || 'E-PRAC-001', hitRatio: 0, isCompleted: false, states: [], extra: [], targetTokens: 0, correctTokens: 0 };
  }
  const raw = String(userAnswer == null ? '' : userAnswer).trim();
  if (!raw) {
    return { ok: false, incompleteReason: 'E-PRAC-003', hitRatio: 0, isCompleted: false, states: [], extra: [], targetTokens: target.fixedTokens.length, correctTokens: 0 };
  }

  const userTokens = raw.split(/\s+/).map(normalizeToken).filter(Boolean);
  const states = [];
  let cursor = 0;

  target.segments.forEach((segment, index) => {
    if (segment.kind === 'placeholder') {
      const nextFixed = target.segments.slice(index + 1).find((item) => item.kind === 'fixed');
      const stop = nextFixed ? normalizeToken(nextFixed.tokens[0]) : null;
      while (cursor < userTokens.length && (!stop || userTokens[cursor] !== stop)) {
        states.push({ token: userTokens[cursor], state: 'placeholder-content' });
        cursor += 1;
      }
      return;
    }
    for (const token of segment.tokens) {
      const want = normalizeToken(token);
      if (userTokens[cursor] === want) {
        states.push({ token, state: 'ok' });
        cursor += 1;
      } else if (userTokens[cursor + 1] === want) {
        states.push({ token: userTokens[cursor], state: 'wrong' });
        states.push({ token, state: 'ok' });
        cursor += 2;
      } else {
        states.push({ token, state: 'missing' });
      }
    }
  });

  const extra = userTokens.slice(cursor);
  const okCount = states.filter((item) => item.state === 'ok').length;
  const targetTokens = target.fixedTokens.length;
  const hitRatio = targetTokens ? Number((okCount / targetTokens).toFixed(4)) : 0;
  const hasBad = states.some((item) => item.state === 'wrong' || item.state === 'missing');
  const isCompleted = hitRatio === 1 && !hasBad && extra.length === 0;

  return { ok: true, hitRatio, isCompleted, states, extra, targetTokens, correctTokens: okCount };
}

module.exports = { buildShadowTarget, diffShadow, normalizeToken };