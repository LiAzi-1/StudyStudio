'use strict';
/**
 * 英语词库镜像：把英语学习插件（独立库 english-learning.db）里的
 * 词库与卡片导出成 vault 里的只读 Markdown，供 Obsidian 浏览 / 检索。
 *
 * 插件未启用或库为空时静默跳过，绝不拖垮笔记主链路。
 * 只写不读：镜像文件上的改动不会回流到插件库。
 */

const fs = require('fs');
const path = require('path');

const V = require('./vault');

const MAX_LIST_PER_DECK = 500;      // 镜像文件里每个词库最多列多少张
const MAX_MAP_CARDS_PER_DECK = 40;  // 知识地图里每个词库最多挂多少张（与地图上限一致）

const CATEGORY_LABELS = { new: '生词', rare: '生僻', writing: '写作', phrase: '短语' };

function categoryLabel(key) {
  return CATEGORY_LABELS[key] || key || '生词';
}

/** 读取插件数据；插件未启用/初始化失败时返回 null。 */
function loadEnglish() {
  try {
    const translationReview = require('../translationReview.js');
    if (typeof translationReview.ensureSchema === 'function') translationReview.ensureSchema();
    const decks = translationReview.listDecks() || [];
    const cards = translationReview.listCards({ limit: 20000 }) || [];
    return { decks, cards };
  } catch (error) {
    console.warn('[Obsidian] 英语词库不可用，跳过镜像:', error?.message || error);
    return null;
  }
}

function build({ vaultDir }) {
  if (!vaultDir) return { ok: false, skipped: true, reason: 'no-vault' };
  const data = loadEnglish();
  if (!data) return { ok: false, skipped: true, reason: 'english-plugin-unavailable' };
  const { decks, cards } = data;
  if (!decks.length && !cards.length) return { ok: false, skipped: true, reason: 'empty' };

  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const byDeck = new Map();
  for (const card of cards) {
    const id = String(card.deck_id || '');
    if (!byDeck.has(id)) byDeck.set(id, []);
    byDeck.get(id).push(card);
  }

  const lines = [];
  lines.push('---');
  lines.push('source: openexam-app');
  lines.push('app_english_mirror: true');
  lines.push(`app_synced_at: ${now.toISOString()}`);
  lines.push('---');
  lines.push('');
  lines.push('# 英语词库镜像');
  lines.push('');
  lines.push(`> 由英语学习插件自动生成，更新于 ${stamp}。共 ${decks.length} 个词库、${cards.length} 张卡片。`);
  lines.push('> 这是只读镜像，在这里修改不会回流到插件库。');
  lines.push('');

  const mindmapDecks = [];
  for (const deck of decks) {
    const id = String(deck.id);
    const list = byDeck.get(id) || [];
    const name = String(deck.name || '未命名词库');
    lines.push(`## ${name}`);
    lines.push('');
    lines.push(`- 分类：${deck.subject || '英语'} · 卡片 ${list.length} 张`);
    lines.push('');
    const shown = list.slice(0, MAX_LIST_PER_DECK);
    for (const card of shown) {
      const word = String(card.focus_en || card.display_en || '').trim();
      if (!word) continue;
      const hint = String(card.hint_zh || '').trim();
      lines.push(`- **${word}**${hint ? ` — ${hint}` : ''}〔${categoryLabel(card.primary_category)}〕`);
    }
    if (list.length > shown.length) lines.push(`- …（余下 ${list.length - shown.length} 张，见插件）`);
    lines.push('');

    mindmapDecks.push({
      name,
      total: list.length,
      cards: list
        .slice(0, MAX_MAP_CARDS_PER_DECK)
        .map((c) => ({
          focus_en: String(c.focus_en || c.display_en || '').trim(),
          hint_zh: String(c.hint_zh || '').trim(),
        }))
        .filter((c) => c.focus_en),
    });
  }

  const dir = path.join(vaultDir, ...V.DIR.bank.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '英语词库.md');
  V.writeFileAtomic(file, `${lines.join('\n').trim()}\n`);

  return {
    ok: true,
    file: path.relative(vaultDir, file).split(path.sep).join('/'),
    deckCount: decks.length,
    total: cards.length,
    decks: mindmapDecks,
  };
}

module.exports = { build };
