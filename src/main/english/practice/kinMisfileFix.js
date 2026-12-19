'use strict';
/**
 * 词库数据修正（幂等，应用启动时执行一次）：
 * 把误写进「可接受答案 / 推荐表达」的同根词与辨析注释迁回词族。
 *
 * 背景：旧导入把资料里的辨析注释（「perplexing(令人费解的)在阅读中更常考」）与派生词
 * （respectful 的 respective）整段塞进了 accepted_answers / alternatives_en ——
 * 前者污染跟打判分（respective 会被判成 respectful 的正确答案），后者让同根词
 * 以「推荐表达」的名义展示。修正口径：
 *   1. accepted_answers 只留「可输入的答案」：含中文注释的条目、非同一词元的同族派生词移出；
 *   2. 移出的同族词落成 ext_kind='kin' 拓展词（同一词库，注释做释义），信息不丢，
 *      记忆树「同根词」分支据此归位；
 *   3. alternatives_en 按同样规则逐条过滤后原样保留其余内容；
 *   4. recommendations_json 里的单英文词同族项（旧版 AI 补充误写）同样移出成拓展词。
 * 不碰同一词元的变形（ratings / witnessed），那是判分需要的合法可接受答案。
 */

const { relateWords, isSingleWord } = require('./wordFamily.js');
const { pickHeadword } = require('./morphemes.js');

const CJK = /[\u4e00-\u9fff]/;
const INFLECT_TAIL = /^(s|es|ed|d|ing|er|est|'s)$/;
const HINT_MAX = 60;

function isInflectionOf(token, focusLower) {
  if (!focusLower) return false;
  if (token === focusLower) return true;
  if (!token.startsWith(focusLower)) return false;
  return INFLECT_TAIL.test(token.slice(focusLower.length));
}

/** 「ratings(复数)特指电视节目的收视率」→ { token: 'ratings', zh: '复数：特指电视节目的收视率' } */
function parseEntry(entry) {
  const raw = String(entry || '').trim();
  const match = raw.match(/^[A-Za-z][A-Za-z'\- ]*/);
  const token = match ? match[0].trim() : '';
  let zh = token ? raw.slice(token.length).trim() : raw;
  const paren = zh.match(/^[（(]([^）)]*)[）)]([\s\S]*)$/);
  if (paren) zh = `${paren[1]}${paren[2] ? `：${paren[2]}` : ''}`;
  return { token: token.replace(/\s+/g, ' '), zh: zh.replace(/^[\s:：,，、]+/, '').trim() };
}

/**
 * @param {object} options
 * @param {object} options.db 已打开的 better-sqlite3 句柄
 * @param {Function} options.insertExtensions treeService.insertExtensions(root, items, kind)
 * @param {Function} options.focusKeyOf treeService.focusKeyOf
 * @param {Function} [options.clearCache] treeService.clearCache
 * @returns {{scanned:number, cleaned:number, moved:number}}
 */
function fixKinMisfile({ db, insertExtensions, focusKeyOf, clearCache } = {}) {
  if (!db || typeof insertExtensions !== 'function' || typeof focusKeyOf !== 'function') {
    return { scanned: 0, cleaned: 0, moved: 0 };
  }

  const existing = new Set(db.prepare(
    "SELECT focus_en, focus_key FROM translation_cards WHERE deleted_at IS NULL",
  ).all().map((row) => String(row.focus_key || focusKeyOf(row.focus_en))));

  const rows = db.prepare(`
    SELECT id, deck_id, focus_en, tag, accepted_answers, alternatives_en, recommendations_json
    FROM translation_cards
    WHERE deleted_at IS NULL AND COALESCE(focus_en, '') <> ''
  `).all();

  let cleaned = 0;
  let moved = 0;

  for (const row of rows) {
    const focusLower = String(row.focus_en || '').trim().toLowerCase();
    const rootKey = focusKeyOf(row.focus_en);
    const head = pickHeadword(row.focus_en);
    if (!head || !rootKey) continue;

    let accepted = [];
    try {
      const parsed = JSON.parse(row.accepted_answers || '[]');
      if (Array.isArray(parsed)) accepted = parsed.map((item) => String(item || ''));
    } catch { accepted = []; }

    let recs = [];
    try {
      const parsed = JSON.parse(row.recommendations_json || '[]');
      if (Array.isArray(parsed)) {
        recs = parsed.map((item) => (typeof item === 'string'
          ? { en: String(item).trim(), zh: '' }
          : { en: String(item?.en || '').trim(), zh: String(item?.zh || '').trim() }))
          .filter((item) => item.en);
      }
    } catch { recs = []; }

    const extensions = [];

    // 1) accepted_answers：注释条目与「兄弟同族词」不是合法答案
    //    口径：衍生自本词的词形（ratings / perplexing / poverty-stricken）保留裸词形，
    //    跟打输入句子表面形态时判分仍然成立；兄弟派生词（respective / respected）
    //    是别的词，输入它不该判对，移出并落成拓展词。
    const keptAccepted = [];
    let acceptedChanged = false;
    for (const entry of accepted) {
      if (!entry.trim()) { acceptedChanged = true; continue; }
      if (CJK.test(entry)) {
        acceptedChanged = true;
        const { token, zh } = parseEntry(entry);
        if (token && isSingleWord(token)
          && relateWords(head, token) === 'kin' && focusKeyOf(token) !== rootKey) {
          extensions.push({ en: token, zh });
          if (token.toLowerCase().startsWith(focusLower)) keptAccepted.push(token);
        }
        continue;
      }
      if (isSingleWord(entry) && !entry.toLowerCase().startsWith(focusLower)
        && relateWords(head, entry) === 'kin' && focusKeyOf(entry) !== rootKey) {
        acceptedChanged = true;
        extensions.push({ en: entry.trim(), zh: '' });
        continue;
      }
      keptAccepted.push(entry);
    }

    // 2) recommendations_json：单英文词同族项是旧版 AI 误写的同根词
    const keptRecs = [];
    let recsChanged = false;
    for (const item of recs) {
      if (isSingleWord(item.en) && focusKeyOf(item.en) !== rootKey
        && relateWords(head, item.en) === 'kin') {
        recsChanged = true;
        extensions.push({ en: item.en, zh: item.zh });
        continue;
      }
      keptRecs.push(item);
    }

    // 3) alternatives_en：按同样规则逐条过滤，其余内容原样保留
    let alternativesChanged = false;
    let alternativesValue = row.alternatives_en;
    if (String(row.alternatives_en || '').trim()) {
      const pieces = String(row.alternatives_en).split(' / ');
      const keptPieces = [];
      for (const piece of pieces) {
        const text = piece.trim();
        if (!text) continue;
        if (CJK.test(text)) { alternativesChanged = true; continue; }
        if (isSingleWord(text) && !text.toLowerCase().startsWith(focusLower)
          && relateWords(head, text) === 'kin' && focusKeyOf(text) !== rootKey) {
          alternativesChanged = true;
          continue;
        }
        keptPieces.push(text);
      }
      if (alternativesChanged) {
        alternativesValue = keptPieces.length ? keptPieces.join(' / ') : null;
      }
    }

    if (!acceptedChanged && !recsChanged && !alternativesChanged) continue;

    // 去重后落成拓展词：已存在的词条不再重建
    const fresh = [];
    const seen = new Set();
    for (const item of extensions) {
      const key = focusKeyOf(item.en);
      if (!key || key === rootKey || seen.has(key)) continue;
      seen.add(key);
      if (existing.has(key)) continue;
      existing.add(key);
      fresh.push(item);
    }

    const now = new Date().toISOString();
    const update = db.prepare(`
      UPDATE translation_cards
      SET accepted_answers = ?, recommendations_json = ?, alternatives_en = ?, updated_at = ?
      WHERE id = ?
    `);
    update.run(
      acceptedChanged ? JSON.stringify(keptAccepted) : row.accepted_answers,
      recsChanged ? (keptRecs.length ? JSON.stringify(keptRecs) : null) : row.recommendations_json,
      alternativesChanged ? alternativesValue : row.alternatives_en,
      now,
      row.id,
    );
    cleaned += 1;

    if (fresh.length) {
      const root = { cardId: row.id, deckId: row.deck_id, focusEn: row.focus_en, tag: row.tag };
      moved += insertExtensions(root, fresh, 'kin') || 0;
    }
  }

  if (cleaned && typeof clearCache === 'function') clearCache();
  return { scanned: rows.length, cleaned, moved };
}

module.exports = { fixKinMisfile, parseEntry, isInflectionOf };
