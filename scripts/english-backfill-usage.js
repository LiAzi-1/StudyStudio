'use strict';
/**
 * 回填「推荐表达 / 音标」：按词库来源文件重新解析一遍，把导入时漏掉的列补进存量卡片。
 *
 * 用法：ELECTRON_RUN_AS_NODE=1 npx electron scripts/english-backfill-usage.js [--dry] [--deck 名称]
 *
 * 只补空字段（已有 recommendations_json / pron 的卡不动），`origin='user'` 的卡跳过；
 * 执行前把插件库复制一份到 .test-tmp/ 备份。
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const DB_PATH = 'D:/StudyStudio/plugins/english-learning/data/english-learning.db';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry');
const deckArg = (() => {
  const at = args.indexOf('--deck');
  return at >= 0 ? String(args[at + 1] || '').trim() : '';
})();

function normalizeKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 「可替换表达」里的中文说明碎片：`熟词僻义：a vicious cycle 指…`、`n.(美国大学兄弟会` */
const JUNK_RE = /熟词僻义|僻义|生义|引申义/;
const POS_ZH_RE = /^(?:[a-z]{1,4}\.|\[[^\]]+\])\s*[（(]?\s*[\u4e00-\u9fa5]/i;

function isJunkPiece(piece) {
  const text = String(piece || '').trim();
  if (!text) return true;
  // 可替换表达一定以英文字母开头；以汉字/数字/括号开头的是被切碎的中文说明
  if (!/^[A-Za-z]/.test(text)) return true;
  if (!/[A-Za-z]{2}/.test(text)) return true;
  return JUNK_RE.test(text) || POS_ZH_RE.test(text);
}

function cleanAlternatives(text) {
  const pieces = String(text || '').split('/').map((item) => item.trim()).filter(Boolean);
  const kept = pieces.filter((piece) => !isJunkPiece(piece));
  return { kept, removed: pieces.length - kept.length };
}

function cleanAccepted(value) {
  let list = [];
  try {
    const parsed = JSON.parse(value || '[]');
    list = Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
  } catch { list = []; }
  const kept = list.filter((piece) => piece && !isJunkPiece(piece));
  return { kept, removed: list.length - kept.length };
}

function backup() {
  const dir = path.join(ROOT, '.test-tmp');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(dir, `usage-backfill-backup-${stamp}.db`);
  fs.copyFileSync(DB_PATH, target);
  return target;
}

function main() {
  if (!fs.existsSync(DB_PATH)) throw new Error(`找不到插件库：${DB_PATH}`);
  const translationReview = require(path.join(ROOT, 'src/main/translationReview.js'));
  const db = new Database(DB_PATH);

  const decks = db.prepare('SELECT id, name, source_file FROM translation_decks ORDER BY created_at').all()
    .filter((deck) => deckArg ? deck.name.includes(deckArg) : true)
    .filter((deck) => deck.source_file && fs.existsSync(deck.source_file));

  if (!decks.length) {
    console.log('没有找到带可读来源文件的词库，退出。');
    return;
  }

  const backupPath = dryRun ? '' : backup();
  console.log(dryRun ? '[dry] 不写库' : `备份：${backupPath}`);

  const selectCards = db.prepare(`
    SELECT id, focus_en, pron, recommendations_json, alternatives_en, accepted_answers, pitfall, origin
    FROM translation_cards
    WHERE deck_id = ? AND COALESCE(deleted_at, '') = ''
  `);
  const updatePron = db.prepare('UPDATE translation_cards SET pron = ?, updated_at = ? WHERE id = ?');
  const updateRec = db.prepare('UPDATE translation_cards SET recommendations_json = ?, updated_at = ? WHERE id = ?');
  const updatePitfall = db.prepare('UPDATE translation_cards SET pitfall = ?, updated_at = ? WHERE id = ?');
  const updateAlternatives = db.prepare('UPDATE translation_cards SET alternatives_en = ?, accepted_answers = ?, updated_at = ? WHERE id = ?');
  const now = new Date().toISOString();

  const total = { decks: 0, cards: 0, pron: 0, rec: 0, recItems: 0, pitfall: 0, alt: 0, missing: 0 };

  for (const deck of decks) {
    const parsed = translationReview.parseTranslationFile(deck.source_file);
    const byFocus = new Map();
    for (const card of parsed.cards) {
      const key = normalizeKey(card.pattern);
      if (!key) continue;
      const current = byFocus.get(key) || { pron: '', recommended: [], rare: '' };
      if (!current.pron && card.pron) current.pron = card.pron;
      if (!current.rare && card.rare) current.rare = card.rare;
      if (Array.isArray(card.recommended) && card.recommended.length) {
        const seen = new Set(current.recommended.map((item) => normalizeKey(item.en)));
        for (const item of card.recommended) {
          const itemKey = normalizeKey(item.en);
          if (!itemKey || seen.has(itemKey)) continue;
          seen.add(itemKey);
          current.recommended.push({ en: item.en, zh: item.zh || '' });
        }
      }
      byFocus.set(key, current);
    }

    const cards = selectCards.all(deck.id);
    total.decks += 1;
    total.cards += cards.length;
    db.transaction(() => {
      for (const card of cards) {
        const source = byFocus.get(normalizeKey(card.focus_en));
        if (!source) { total.missing += 1; continue; }
        if (String(card.origin || '') === 'user') continue;
        if (!card.pron && source.pron) {
          total.pron += 1;
          if (!dryRun) updatePron.run(source.pron, now, card.id);
        }
        const hasRec = String(card.recommendations_json || '').trim();
        if (!hasRec && source.recommended.length) {
          total.rec += 1;
          total.recItems += source.recommended.length;
          if (!dryRun) updateRec.run(JSON.stringify(source.recommended.slice(0, 6)), now, card.id);
        }
        // 熟词僻义：资料里单独一列，旧导入整列被塞进 alternatives_en，这里补进避坑提醒
        const pitfall = String(card.pitfall || '');
        if (source.rare && !pitfall.includes(source.rare)) {
          total.pitfall += 1;
          if (!dryRun) updatePitfall.run([pitfall, source.rare].filter(Boolean).join(' · '), now, card.id);
        }
        // 清掉被当成「可替换表达」的中文说明碎片
        const alt = cleanAlternatives(card.alternatives_en);
        const accepted = cleanAccepted(card.accepted_answers);
        if (alt.removed || accepted.removed) {
          total.alt += 1;
          if (!dryRun) {
            updateAlternatives.run(
              alt.kept.join(' / '),
              JSON.stringify(accepted.kept),
              now,
              card.id,
            );
          }
        }
      }
    })();
    console.log(`- ${deck.name}：${cards.length} 张，来源 ${path.basename(deck.source_file)}`);
  }

  console.log(JSON.stringify(total, null, 1));
  db.close();
}

main();
