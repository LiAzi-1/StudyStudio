'use strict';
/**
 * 内置词库：四六级 / 考研单词（离线，来自随插件分发的 ECDICT 裁剪词表）。
 *
 * 设计原则：
 * - 纯数据、幂等：首次启动按考试标签生成三套独立卡组，写入后用 english_settings 标记，
 *   二次启动只做一次廉价的标记查询，不重复插入、不产生重复卡。
 * - 不碰既有数据：只新增 3 个词库与其卡片，不改任何历史卡组 / 复习记录 / 设置。
 * - 适配性：
 *   * 稳定 deck id 前缀 `trdeck_z_builtin_`：在「全部词库」新课队列里排在用户自有词库之后，
 *     不会抢占用户原有生词（新课队列按 deck_id 升序取）。
 *   * 缺音标留空、释义多义/技术义清洗截断，绝不把 `[计]/[医]` 这类噪声灌进 hint_zh。
 *   * 单个词一张卡（card_kind='word'），state=0 新卡，每天按固定新课上限抽取，不会一次灌爆。
 *   * 纯 DB 数据，桌面端 / 移动端共用同一套 API，天然可用。
 */

const dict = require('../paper/dict.js');
const { normalizeVariant } = require('../phrase/variants.js');

const FLAG_KEY = 'builtin_vocab_seeded_v1';

const DECKS = [
  { key: 'cet4', tag: 'cet4', id: 'trdeck_z_builtin_cet4', name: '四级词汇', sourceRef: 'builtin:cet4' },
  { key: 'cet6', tag: 'cet6', id: 'trdeck_z_builtin_cet6', name: '六级词汇', sourceRef: 'builtin:cet6' },
  { key: 'ky', tag: 'ky', id: 'trdeck_z_builtin_ky', name: '考研词汇', sourceRef: 'builtin:ky' },
];

const DEF_MAX = 80;

/**
 * 清洗 ECDICT 释义：去掉 `[计]/[医]/[经]/[化]` 之类技术义行，压缩换行与分隔符，
 * 多词性用「；」连接，超长截断。空释义回退占位，保证 prompt_zh 非空。
 */
function cleanDefinition(raw) {
  // ECDICT 的 t 里换行既有真实换行也有字面量 "\n"/"\r\n"，统一归一化后再拆分
  const text = String(raw || '')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\r/g, '');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return '（暂无释义）';
  const kept = lines.filter((line) => !/^\[[^\]]+\]/.test(line));
  let merged = (kept.length ? kept : lines)
    .join('；')
    .replace(/[ \t]+/g, ' ')
    .replace(/；{2,}/g, '；')
    .replace(/^[；;，,\s]+|[；;，,\s]+$/g, '')
    .trim();
  if (merged.length > DEF_MAX) {
    merged = `${merged.slice(0, DEF_MAX).replace(/[，,；;、\s]+$/, '')}…`;
  }
  return merged || '（暂无释义）';
}

/** 只保留可用作单词卡片的词条（单 token、含字母）。 */
function isUsableWord(word) {
  const value = String(word || '');
  return Boolean(value) && !/\s/.test(value) && /[a-z]/i.test(value);
}

function ensureSettingsTable(db) {
  try {
    db.exec('CREATE TABLE IF NOT EXISTS english_settings (key TEXT PRIMARY KEY, value TEXT)');
  } catch { /* 表结构异常时由调用方兜住 */ }
}

function readFlag(db) {
  try {
    return db.prepare('SELECT value FROM english_settings WHERE key = ?').get(FLAG_KEY) || null;
  } catch {
    return null;
  }
}

function writeFlag(db, summary) {
  try {
    db.prepare('INSERT OR REPLACE INTO english_settings (key, value) VALUES (?, ?)')
      .run(FLAG_KEY, JSON.stringify(summary));
  } catch { /* 标记写失败最多导致下次重试（仍幂等） */ }
}

/**
 * 幂等写入内置词库。返回 { ok, skipped?, counts?, reason? }。
 * @param {object} db better-sqlite3 句柄（已建表）
 * @param {{ dictPath?: string }} [options]
 */
function seedBuiltinDecks(db, options = {}) {
  if (!db || typeof db.prepare !== 'function') return { ok: false, code: 'E-NO-DB' };
  // 已在事务中：推迟到下一次非事务调用，避免嵌套事务
  if (db.inTransaction) return { ok: true, skipped: true, reason: 'in-transaction' };

  ensureSettingsTable(db);
  if (readFlag(db)) return { ok: true, skipped: true, reason: 'already-seeded' };

  // 加载离线词表（路径可由调用方从插件数据域解析）
  const loaded = options.dictPath ? dict.load(options.dictPath) : dict.load();
  if (!loaded) return { ok: false, code: 'E-DICT-MISSING', message: '未找到离线词典，跳过内置词库写入' };

  const now = new Date().toISOString();
  const insertDeck = db.prepare(`
    INSERT OR IGNORE INTO translation_decks (id, name, subject, created_at, updated_at)
    VALUES (?, ?, '英语', ?, ?)
  `);
  const insertCard = db.prepare(`
    INSERT OR IGNORE INTO translation_cards (
      id, deck_id, subject, prompt_zh, answer_en, state, due_at,
      stability, difficulty, elapsed_days, scheduled_days, reps, lapses,
      created_at, updated_at, primary_category, categories, origin,
      focus_en, focus_blocks, focus_key, hint_zh, lemma, sense_key,
      card_kind, focus_type, extraction_status, source_type, source_ref, pron
    ) VALUES (
      ?, ?, '英语', ?, ?, 0, ?,
      0, 0, 0, 0, 0, 0,
      ?, ?, 'new', '["new"]', 'builtin',
      ?, ?, ?, ?, ?, 'default',
      'word', 'word', 'ready', 'builtin', ?, ?
    )
  `);

  const counts = {};
  let total = 0;
  const run = db.transaction(() => {
    for (const deck of DECKS) {
      insertDeck.run(deck.id, deck.name, now, now);
      const words = dict.byTag(deck.tag);
      let inserted = 0;
      for (const item of words) {
        const word = String(item.word || '').trim();
        if (!isUsableWord(word)) continue;
        const def = cleanDefinition(item.t);
        const cardId = `bcard_${deck.key}_${word}`;
        const focusKey = normalizeVariant(word).slice(0, 120);
        const result = insertCard.run(
          cardId, deck.id, def, word, now,
          now, now,
          word, JSON.stringify([word]), focusKey, def, word,
          deck.sourceRef, String(item.p || ''),
        );
        if (result.changes > 0) inserted += 1;
      }
      counts[deck.key] = { deckId: deck.id, name: deck.name, inserted, candidates: words.length };
      total += inserted;
    }
  });
  run();

  const summary = { seededAt: now, total, counts };
  writeFlag(db, summary);
  return { ok: true, skipped: false, total, counts };
}

module.exports = { seedBuiltinDecks, cleanDefinition, DECKS, FLAG_KEY };
